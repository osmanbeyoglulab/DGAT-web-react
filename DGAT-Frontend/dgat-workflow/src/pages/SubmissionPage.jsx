// src/pages/SubmissionPage.jsx
import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3001';

export default function SubmissionPage() {
  const [file, setFile] = useState(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const navigate = useNavigate();

  const [samples, setSamples] = useState([]);
  const [selectedSampleId, setSelectedSampleId] = useState('');
  const [loadingSamples, setLoadingSamples] = useState(true);
  const [startingSample, setStartingSample] = useState(false);

  useEffect(() => {
    let mounted = true;
    fetch(`${BACKEND_URL}/api/samples`)
      .then((res) => res.json())
      .then((data) => {
        if (!mounted) return;
        const arr = Array.isArray(data) ? data : [];
        setSamples(arr);
        if (arr.length > 0) setSelectedSampleId(arr[0].id);
      })
      .catch(() => {
        // Do not block manual upload if sample listing fails
      })
      .finally(() => {
        if (mounted) setLoadingSamples(false);
      });
    return () => { mounted = false; };
  }, []);

  const selectedSample = samples.find((s) => s.id === selectedSampleId);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!file || file.length === 0) {
      return setError('Validation Failed: Please select a document.');
    }
    setError('');
    const jobId = crypto.randomUUID();
    navigate(`/status/${jobId}`, {
      state: { name, email, files: Array.from(file), jobId }
    });
  };

  const handleRunSample = async () => {
    if (!selectedSampleId) return;
    setError('');
    setStartingSample(true);
    try {
      const res = await fetch(
        `${BACKEND_URL}/api/samples/${encodeURIComponent(selectedSampleId)}/run`,
        { method: 'POST' }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start sample job');
      navigate(`/status/${data.jobId}`, {
        state: {
          sample: true,
          jobId: data.jobId,
          sampleName: selectedSample?.displayName || selectedSampleId
        }
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setStartingSample(false);
    }
  };

  const handleDownloadSample = async () => {
    if (!selectedSampleId) return;
    try {
      const res = await fetch(
        `${BACKEND_URL}/api/samples/${encodeURIComponent(selectedSampleId)}/download-url`
      );
      const data = await res.json();
      if (data.downloadUrl) {
        window.open(data.downloadUrl, '_blank', 'noopener,noreferrer');
      } else {
        setError('Could not create sample download link.');
      }
    } catch {
      setError('Could not create sample download link.');
    }
  };

  return (
    <div className="card text-left-card">
      <h2>Submit Data for Analysis</h2>

      {/* One-click sample section */}
      <div className="sample-box" style={{ marginBottom: '1.5rem' }}>
        <h3>Try with a sample dataset</h3>
        {loadingSamples ? (
          <p>Loading sample datasets...</p>
        ) : samples.length === 0 ? (
          <p>
            No sample datasets are currently available. You can still upload your
            own <code>.h5ad</code> file below.
          </p>
        ) : (
          <>
            <div className="form-group">
              <label>Sample dataset:</label>
              <select
                value={selectedSampleId}
                onChange={(e) => setSelectedSampleId(e.target.value)}
              >
                {samples.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.displayName} ({s.sizeMB} MB)
                  </option>
                ))}
              </select>
            </div>

            {selectedSample?.description && (
              <p className="small">{selectedSample.description}</p>
            )}

            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginTop: '0.75rem' }}>
              <button
                type="button"
                className="btn-primary"
                onClick={handleRunSample}
                disabled={startingSample}
                style={{ width: 'auto' }}
              >
                {startingSample ? 'Starting sample job...' : 'Run Sample Analysis'}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={handleDownloadSample}
                style={{ width: 'auto' }}
              >
                Download Sample (.h5ad)
              </button>
            </div>
            <p className="small" style={{ marginTop: '0.75rem' }}>
              Runs the exact same pipeline as an uploaded file and returns a
              bookmarkable status link.
            </p>
          </>
        )}
      </div>

      <hr
        style={{
          margin: '1.5rem 0',
          border: 'none',
          borderTop: '1px solid var(--border-color)'
        }}
      />

      {/* Manual upload form */}
      <form onSubmit={handleSubmit}>
        <div className="form-group">
          <label>Name (Optional):</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="form-group">
          <label>Email (Optional - for notification):</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="form-group">
          <label>Upload Spatial Data (.h5ad):</label>
          <input
            type="file"
            accept=".h5ad"
            multiple
            onChange={(e) => setFile(e.target.files)}
          />
        </div>
        {error && <p className="error-text">{error}</p>}
        <button type="submit" className="btn-primary">
          Submit for Analysis
        </button>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="btn-secondary"
          style={{ marginTop: '10px' }}
        >
          Back to Home
        </button>
      </form>
    </div>
  );
}