// src/pages/StatusPage.jsx
import React, { useState, useEffect } from 'react';
import { useParams, useLocation } from 'react-router-dom';
import { useFileUploader } from '../hooks/useFileUploader';

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3001';

export default function StatusPage() {
  const { jobId } = useParams();
  const location = useLocation();
  
  const files = location.state?.files || [];
  const hasFiles = files.length > 0;
  const isSample = Boolean(location.state?.sample);
  const sampleName = location.state?.sampleName || '';

  const email = location.state?.email || '';
  
  const [jobStatus, setJobStatus] = useState('queued');
  const [uploadError, setUploadError] = useState(null);

  // Reuse your existing hook to handle the actual upload
  // Pass the jobId into the hook so it sends it to the backend
  const { currentBatch, totalBatches, isUploading, uploadComplete, error } = 
    useFileUploader(files, email, jobId, 5);

  // Poll the backend for status updates
  useEffect(() => {
    if (uploadError || error) {
      setJobStatus('failed');
      return;
    }

    if (isUploading) {
      setJobStatus('uploading');
      return;
    }

    if (uploadComplete) {
      setJobStatus('processing');
      
      // Poll the backend every 5 seconds
      const interval = setInterval(async () => {
        try {
          const res = await fetch(`${BACKEND_URL}/api/status/${jobId}`);
          const data = await res.json();
          if (data.status === 'completed') {
            setJobStatus('completed');
            clearInterval(interval);
          } else if (data.status === 'failed') {
            setJobStatus('failed');
            clearInterval(interval);
          }
        } catch (err) {
          console.error("Error polling status", err);
        }
      }, 5000);
      
      return () => clearInterval(interval);
    }
    // If there are no files in the state (e.g., user refreshed the page),
    if (!location.state?.files || location.state.files.length === 0) {
      setJobStatus('processing');
      return; 
    }
  }, [isUploading, uploadComplete, jobId, error, uploadError]);

  return (
    <div className="card text-center">
      <h2>Job Status</h2>
      <p style={{ fontSize: '1.2rem', margin: '1rem 0', color: 'var(--primary)' }}>
        <strong>Bookmark this link:</strong> {window.location.href}
      </p>
      <p>Job ID: <code>{jobId}</code></p>

      <div style={{ margin: '2rem 0' }}>
        {jobStatus === 'uploading' && (
          <h3>⏳ Uploading data (Batch {currentBatch} of {totalBatches})...</h3>
        )}
        {jobStatus === 'processing' && (
          <h3>🧬 Analysis in progress. You can close this tab and check back later.</h3>
        )}
        {jobStatus === 'completed' && (
          <div className="success-card">
            <h3>✅ Analysis Complete!</h3>
            <button className="btn-primary">View Results</button>
          </div>
        )}
        {jobStatus === 'failed' && (
          <h3 className="error-text">❌ Job failed. Please try again.</h3>
        )}
      </div>
    </div>
  );
}