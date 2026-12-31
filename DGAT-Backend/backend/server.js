// server.js
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
require('dotenv').config();


const {
  generateUploadSasToken,
  listSamples,
  getSample,
  generateSampleDownloaUrl,
  SAMPLE_CONTAINER
} = require('./azure/blobService');

const { enqueueAnalysisTask } = require('./azure/queueService');
const { sendAnalysisCompleteEmail } = require('./azure/emailService'); // <-- Import

const app = express();
const PORT = process.env.PORT || 3001;
const jobStatusStore = new Map();

// Middleware
app.use(cors()); // Allow your React app to communicate with this API
app.use(express.json()); // Parse incoming JSON payloads

// ---------------------------------------------------------------------------
// In-memory job store (for local/demo use)
// Each entry: { status, updatedAt, createdAt, sample?, resultsSummary?, proteins?, error? }
// For production durability, migrate this to Cosmos DB / Redis / Table Storage.
// ---------------------------------------------------------------------------

function createJobRecord(extra = {}) {
  const now = new Date();
  return {
    status: 'queued',
    createdAt: now,
    updatedAt: now,
    ...extra
  };
}



// ---------------------------------------------------------------------------
// Health / root
// ---------------------------------------------------------------------------
app.get('/', (req, res) => {
  res.status(200).json({
    status: 'online',
    service: 'DGAT Backend API'
  });
});

// Route 1: Frontend asks for permission to upload a specific file
app.post('/api/upload/init', async (req, res) => {
  try {
    const { fileName, fileSize } = req.body || {};

    if (!fileName || !fileSize) {
      return res.status(400).json({ error: 'fileName and fileSize are required' });
    }

    // Generate a unique blob name to prevent overwriting files with the same name
    const containerName = process.env.AZURE_CONTAINER_NAME || 'raw-uploads';
    const uniqueBlobName = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}-${fileName}`;
    const { blobUrl } = await generateUploadSasToken(containerName, uniqueBlobName);

    res.status(200).json({
      uploadUrl: blobUrl,
      blobName: uniqueBlobName
    });

  } catch (error) {
    console.error('Error generating SAS token:', error);
    res.status(500).json({ error: 'Failed to generate upload URL' });
  }
});

// Route 2: Frontend notifies the backend that the upload to Azure Blob Storage is complete
app.post('/api/upload/complete', async (req, res) => {
  try {
    const { blobName, userEmail, originalFileName, jobId } = req.body || {};
    if (!blobName || !jobId) {
      return res.status(400).json({ error: 'blobName and jobID are required' });
    }
    // 1. Initialize job status
    jobStatusStore.set(jobId, createJobRecord({ sample: false }));

    // Trigger the DGAT tool by sending a message to the queue with the jobid
    await enqueueAnalysisTask(
      blobName, 
      userEmail || '', 
      originalFileName || blobName, 
      jobId, 
      process.env.AZURE_CONTAINER_NAME || 'raw-uploads'
    );

    res.status(200).json({
      success: true,
      message: 'File successfully queued for analysis',
    });

  } catch (error) {
    console.error('Error enqueueing task:', error);
    res.status(500).json({ error: 'Failed to queue file for analysis' });
  }
});

// this is for retrieving the job
app.get('/api/status/:jobId', (req, res) => {
  const { jobId } = req.params;
    const job = jobStatusStore.get(jobId);

  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }

  res.status(200).json({
    jobId,
    ...job
  });
});

// List all jobs (in-memory). For production, back this with a database
// and protect the route with authentication.
app.get('/api/admin/jobs', (req, res) => {
  // Convert the Map to an array of objects
  const jobs = Array.from(jobStatusStore.entries()).map(([jobId, data]) => ({
    jobId,
    ...data
  }));

  // Sort so the newest jobs are at the top
  jobs.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));

  res.status(200).json(jobs);
});

// Add this new route to receive updates from the Python worker
app.post('/api/status/:jobId', (req, res) => {
  const { jobId } = req.params;
  const { status, resultsSummary, proteins, error } = req.body || {};

  const existing = jobStatusStore.get(jobId);

  if (!existing) {
    return res.status(404).json({ error: 'Job not found' });
  }

  const updated = {
    ...existing,
    updatedAt: new Date()
  };

if (status) updated.status = status;

  if (resultsSummary && typeof resultsSummary === 'object') {
    updated.resultsSummary = {
      ...(existing.resultsSummary || {}),
      ...resultsSummary
    };
  }

  if (Array.isArray(proteins)) {
    updated.proteins = proteins;
  }

  if (error) {
    updated.error = String(error);
  }

  jobStatusStore.set(jobId, updated);
  console.log(`📡 Updated Job ${jobId} to ${updated.status}`);

  res.status(200).json({ success: true });
});

// Email route (invoked by Queue Worker when user supplied an email)
app.post('/api/analyze/complete', async (req, res) => {
  try {
    const { email, fileName, simulatedResults, results } = req.body || {};  

    if (!email || !fileName) {
      return res.status(400).json({ error: 'email and fileName are required' });
    }

    // Mock AI analysis results for the demo
    const resultsText =
      simulatedResults ||
      (results ? JSON.stringify(results, null, 2) : 'Analysis completed successfully.');

    // Send the email
    await sendAnalysisCompleteEmail(email, fileName, resultsText);

    res.status(200).json({ success: true, message: 'Email sent successfully' });

  } catch (error) {
    console.error('Error in /api/analyze/complete:', error.message);
    res.status(500).json({ error: 'Failed to send email' });
  }
});

// List available sample datasets
app.get('/api/samples', async (req, res) => {
  try {
    const samples = await listSamples();
    res.status(200).json(samples);
  } catch (error) {
    console.error('❌ Error listing samples:', error.message);
    res.status(500).json({ error: 'Failed to list sample datasets' });
  }
});

// Start a sample analysis job
app.post('/api/samples/:sampleId/run', async (req, res) => {
  try {
    const sample = await getSample(req.params.sampleId);
    const jobId = crypto.randomUUID();

    jobStatusStore.set(
      jobId,
      createJobRecord({
        sample: true,
        sampleId: sample.id,
        fileName: sample.blobName
      })
    );

    await enqueueAnalysisTask(
      sample.blobName, 
      '', 
      sample.blobName, 
      jobId, 
      SAMPLE_CONTAINER);

    res.status(200).json({
      success: true,
      jobId,
      sampleId: sample.id,
      blobName: sample.blobName
    });
  } catch (error) {
    if (error.message === 'Sample not found') {
      return res.status(404).json({ error: 'Sample not found' });
    }
    console.error('❌ Error starting sample job:', error.message);
    res.status(500).json({ error: 'Failed to start sample job' });
  }
});

// Issue a short-lived download URL for a sample
app.get('/api/samples/:sampleId/download-url', async (req, res) => {
  try {
    const downloadUrl = await generateSampleDownloadUrl(req.params.sampleId);
    res.status(200).json({ downloadUrl });
  } catch (error) {
    if (error.message === 'Sample not found') {
      return res.status(404).json({ error: 'Sample not found' });
    }
    console.error('❌ Error creating sample download URL:', error.message);
    res.status(500).json({ error: 'Failed to create download URL' });
  }
});

app.listen(PORT, '0.0.0.0', async () => {
  console.log(`Backend API running on port ${PORT}`);
});