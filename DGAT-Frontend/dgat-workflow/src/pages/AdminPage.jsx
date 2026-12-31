// src/pages/AdminPage.jsx
import React, { useState, useEffect } from 'react';

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3001';

export default function AdminPage() {
  const [jobs, setJobs] = useState([]);
  const [loading, setLoading] = useState(true);

  const fetchJobs = async () => {
    try {
      const response = await fetch(`${BACKEND_URL}/api/admin/jobs`);
      const data = await response.json();
      setJobs(data);
    } catch (error) {
      console.error("Failed to fetch jobs:", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchJobs();
    // Refresh the list every 5 seconds
    const interval = setInterval(fetchJobs, 5000);
    return () => clearInterval(interval);
  }, []);

  if (loading) return <div className="card">Loading jobs...</div>;

  return (
    <div className="card" style={{ maxWidth: '900px', width: '100%' }}>
      <h2>Admin Dashboard - All Jobs</h2>
      <p>Auto-refreshing every 5 seconds.</p>
      
      {jobs.length === 0 ? (
        <p>No jobs have been submitted yet.</p>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '1rem', textAlign: 'left' }}>
          <thead>
            <tr style={{ borderBottom: '2px solid #ccc' }}>
              <th style={{ padding: '10px' }}>Job ID</th>
              <th style={{ padding: '10px' }}>Status</th>
              <th style={{ padding: '10px' }}>Last Updated</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((job) => (
              <tr key={job.jobId} style={{ borderBottom: '1px solid #eee' }}>
                <td style={{ padding: '10px', fontFamily: 'monospace', fontSize: '0.85rem' }}>
                  <a href={`/status/${job.jobId}`} target="_blank" rel="noreferrer">
                    {job.jobId.split('-')[0]}...
                  </a>
                </td>
                <td style={{ padding: '10px' }}>
                  <span style={{
                    padding: '4px 8px',
                    borderRadius: '4px',
                    fontSize: '0.85rem',
                    backgroundColor: job.status === 'completed' ? '#d1fae5' : 
                                     job.status === 'processing' ? '#fef3c7' : '#e5e7eb',
                    color: job.status === 'completed' ? '#065f46' : 
                           job.status === 'processing' ? '#92400e' : '#374151'
                  }}>
                    {job.status.toUpperCase()}
                  </span>
                </td>
                <td style={{ padding: '10px', fontSize: '0.9rem', color: '#666' }}>
                  {new Date(job.updatedAt).toLocaleTimeString()}
                </td>
                <td style={{ padding: '10px' }}>
                  <a href={`/status/${job.jobId}`} target="_blank" rel="noreferrer">
                    View Results
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}