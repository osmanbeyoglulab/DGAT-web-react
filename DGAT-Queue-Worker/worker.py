# DGAT-Queue-Worker/worker.py
import os
import time
import json
import requests
from azure.storage.queue import QueueClient
from azure.storage.blob import BlobClient

# Environment Variables
CONNECTION_STRING = os.getenv("AZURE_STORAGE_CONNECTION_STRING")
QUEUE_NAME = os.getenv("AZURE_QUEUE_NAME", "dgat-analysis-queue")
CONTAINER_NAME = os.getenv("AZURE_CONTAINER_NAME", "raw-uploads")
DGAT_API_URL = os.getenv("DGAT_API_URL", "http://dgat-ai-worker:80/analyze")
BACKEND_URL = os.getenv("BACKEND_URL", "http://host.docker.internal:3001")

AI_HEALTH_URL = DGAT_API_URL.replace("/analyze", "/health")

queue_client = QueueClient.from_connection_string(CONNECTION_STRING, QUEUE_NAME)

# Helper Functions
def wake_ai_worker(max_attempts=30, delay_seconds=10):
    """
    Wait for the AI Worker /health endpoint to return 200.
    Handles Container Apps scale-to-zero cold starts and model downloads.
    If /health is not available (older image), falls back after a few attempts.
    """
    print(f"🔎 Checking AI Worker health at {AI_HEALTH_URL}...")

    for attempt in range(1, max_attempts + 1):
        try:
            response = requests.get(AI_HEALTH_URL, timeout=15)

            if response.status_code == 200:
                print("✅ AI Worker is awake and healthy.")
                return True

            # Older AI Worker images may return 404 on /health.
            # Treat 404 as "up but no health route" and proceed.
            if response.status_code == 404:
                print("⚠️ AI Worker has no /health route (404). Proceeding anyway.")
                return True

            print(
                f"⚠️ AI Worker returned {response.status_code} "
                f"(attempt {attempt}/{max_attempts}). Retrying..."
            )

        except requests.exceptions.RequestException as e:
            print(
                f"⏳ AI Worker not reachable yet "
                f"(attempt {attempt}/{max_attempts}): {e}"
            )

        time.sleep(delay_seconds)

    print("❌ AI Worker did not become healthy in time.")
    return False

def update_backend_status(job_id, status, results=None):
    """
    Update the Node backend job status.
    Optionally attaches resultsSummary / proteins when completing.
    """
    if not job_id:
        return

    payload = {"status": status}

    if results and isinstance(results, dict):
        # Pass through optional summary fields if present
        summary = results.get("resultsSummary") or results.get("summary")
        if summary:
            payload["resultsSummary"] = summary

        proteins = results.get("proteins")
        if proteins:
            payload["proteins"] = proteins

        processing_time = results.get("processing_time_seconds")
        if processing_time is not None:
            payload.setdefault("resultsSummary", {})
            payload["resultsSummary"]["processingTimeSeconds"] = processing_time

    try:
        requests.post(
            f"{BACKEND_URL}/api/status/{job_id}",
            json=payload,
            timeout=30,
        )
        print(f"📡 Updated Job {job_id} to {status}")
    except Exception as e:
        print(f"⚠️ Failed to update status for Job {job_id}: {e}")


def process_message(msg):
    """
    Process a single queue message.
    Returns True on success, False on failure.
    """
    job_id = None
    container_name = CONTAINER_NAME
    blob_name = None

    try:
        data = json.loads(msg.content)

        blob_name = data.get("blobName")
        user_email = data.get("userEmail") or ""
        original_file_name = data.get("originalFileName") or blob_name
        job_id = data.get("jobId")
        container_name = data.get("containerName") or CONTAINER_NAME

        if not blob_name or not job_id:
            print(f"❌ Malformed message (missing blobName or jobId): {data}")
            return False

        print(
            f"Processing {blob_name} from {container_name} (Job ID: {job_id})..."
        )

        # 1. Mark job as processing
        update_backend_status(job_id, "processing")

        # 2. Wake / wait for AI Worker
        if not wake_ai_worker():
            raise RuntimeError("AI Worker is not healthy")

        # 3. Download blob from the correct container
        print(f"⬇️ Downloading {blob_name} from {container_name}...")
        try:
            blob_client = BlobClient.from_connection_string(
                CONNECTION_STRING, container_name, blob_name
            )
            file_data = blob_client.download_blob().readall()
        except Exception as download_err:
            print(
                f"❌ Blob download failed: container='{container_name}' "
                f"blob='{blob_name}' error={download_err}"
            )
            raise

        # 4. Send file to AI Worker
        print("🧬 Sending file to AI Worker...")
        files = {
            "file": (original_file_name, file_data, "application/octet-stream")
        }
        response = requests.post(DGAT_API_URL, files=files, timeout=900)
        response.raise_for_status()

        analysis_results = response.json()
        print(f"✅ Analysis complete for {blob_name}")

        # 5. Mark job completed (pass results metadata if available)
        update_backend_status(job_id, "completed", results=analysis_results)

        # 6. Trigger email only if user provided one
        if user_email:
            email_payload = {
                "email": user_email,
                "fileName": original_file_name,
                "simulatedResults": json.dumps(analysis_results)[:4000],
            }
            try:
                requests.post(
                    f"{BACKEND_URL}/api/analyze/complete",
                    json=email_payload,
                    timeout=30,
                )
                print("✅ Email notification triggered.")
            except Exception as email_err:
                print(
                    f"⚠️ Failed to trigger email, but analysis succeeded: {email_err}"
                )
        else:
            print("ℹ️ No email provided; skipping notification.")

        return True

    except Exception as e:
        print(f"❌ Error processing message: {e}")
        if job_id:
            update_backend_status(job_id, "failed")
        return False

# Main Loop

def main():
    # --- ADDED QUEUE CREATION LOGIC ---
    try:
        # Attempt to create the queue. 
        queue_client.create_queue()
        print(f"Created queue '{QUEUE_NAME}'.")
    except Exception:
        # It will likely throw an error if it already exists, which is fine.
        print(f"Queue '{QUEUE_NAME}' already exists or could not be created. Proceeding...")
    # ----------------------------------

    print(f"Queue Worker started. Listening to '{QUEUE_NAME}'...")
    
    while True:
        try:
            # Poll the queue
            messages = queue_client.receive_messages(
                messages_per_page=1, 
                visibility_timeout=1800
            )
            
            for msg in messages:
                # Long visibility timeout for DGAT inference (~30 min)
                messages = queue_client.receive_messages(
                    messages_per_page=1,
                    visibility_timeout=1800,
                )

                for msg in messages:
                    success = process_message(msg)

                    # Delete message on success; on failure mark failed and delete
                    # to avoid endless retry loops of a bad message.
                    try:
                        queue_client.delete_message(msg)
                        if success:
                            print("Message deleted from queue.")
                        else:
                            print("Failed message deleted from queue to prevent retry loop.")
                    except Exception as del_err:
                        print(f"⚠️ Failed to delete message: {del_err}")

            time.sleep(3)

        except Exception as loop_error:
            print(f"❌ Error polling queue: {loop_error}")
            time.sleep(5) # Wait a bit longer if there's a connection error

if __name__ == "__main__":
    main()