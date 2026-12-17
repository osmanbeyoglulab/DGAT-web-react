// server.js
const express = require('express');
const cors = require('cors');
require('dotenv').config();

const { generateUploadSasToken } = require('./azure/blobService');
const { enqueueAnalysisTask } = require('./azure/queueService');
const { configureAzuriteCors } = require('./setCors'); 
const { sendAnalysisCompleteEmail } = require('./azure/emailService'); // <-- Import
const { QueueServiceClient } = require('@azure/storage-queue');

const app = express();
const PORT = process.env.PORT || 3001;
const jobStatusStore = new Map();

// Middleware
app.use(cors()); // Allow your React app to communicate with this API
app.use(express.json()); // Parse incoming JSON payloads

// Route 1: Frontend asks for permission to upload a specific file
app.post('/api/upload/init', async (req, res) => {
  try {
    const { fileName, fileSize } = req.body;

    if (!fileName || !fileSize) {
      return res.status(400).json({ error: 'fileName and fileSize are required' });
    }

    // Generate a unique blob name to prevent overwriting files with the same name
    const uniqueBlobName = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}-${fileName}`;

    // Get the secure SAS URL from Azure
    const { blobUrl } = await generateUploadSasToken(process.env.AZURE_CONTAINER_NAME, uniqueBlobName);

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
    const { blobName, userEmail, originalFileName, jobId } = req.body;
    if (!blobName || !jobId) {
      return res.status(400).json({ error: 'blobName and jobID are required' });
    }
    // 1. Initialize job status
    jobStatusStore.set(jobId, { status: 'queued', updatedAt: new Date() });

    // Trigger the DGAT tool by sending a message to the queue with the jobid
    await enqueueAnalysisTask(blobName, userEmail, originalFileName, jobId);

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
  const jobId = req.params.jobId;
  const status = jobStatusStore.get(jobId);
  
  if (!status) {
    return res.status(404).json({ error: 'Job not found' });
  }
  
  res.status(200).json(status);
});

// Add this endpoint near your other app.get routes
app.get('/api/admin/jobs', (req, res) => {
  // Convert the Map to an array of objects
  const jobs = Array.from(jobStatusStore.entries()).map(([jobId, data]) => ({
    jobId,
    ...data
  }));
  
  // Sort so the newest jobs are at the top
  jobs.sort((a, b) => b.updatedAt - a.updatedAt);
  
  res.status(200).json(jobs);
});

// Add this new route to receive updates from the Python worker
app.post('/api/status/:jobId', (req, res) => {
  const { jobId } = req.params;
  const { status } = req.body;
  
  if (jobStatusStore.has(jobId)) {
    jobStatusStore.set(jobId, { status, updatedAt: new Date() });
    console.log(`Updated Job ${jobId} to ${status}`);
    return res.status(200).json({ success: true });
  }
  
  res.status(404).json({ error: 'Job not found' });
});

// Simulated endpoint to trigger the email (for local testing)
app.post('/api/analyze/complete', async (req, res) => {
  try {
    const { email, fileName, simulatedResults } = req.body;  //this is currently set to simulated results should just be results but will leave it as it 

    if (!email || !fileName) {
      return res.status(400).json({ error: 'email and fileName are required' });
    }

    // Mock AI analysis results for the demo
    const mockResults = simulatedResults || `Document processed successfully.\nAI Summary: This document appears to be a valid submission.\nConfidence Score: 98%`;

    // Send the email
    await sendAnalysisCompleteEmail(email, fileName, mockResults);

    res.status(200).json({ success: true, message: 'Email sent successfully' });

  } catch (error) {
    console.error('Error in /api/analyze/complete:', error);
    res.status(500).json({ error: 'Failed to send email' });
  }
});

// Start the server
app.listen(PORT, async () => { // <-- Make callback async
  console.log(`Backend API running on http://localhost:${PORT}`);
  await configureAzuriteCors(); // <-- Run CORS setup on startup
});