// src/pages/HomePage.jsx
import React from 'react';
import { Link } from 'react-router-dom';

export default function HomePage() {
  return (
    <div className="landing-container">
      {/* Hero Section */}
      <section className="card landing-hero">
        <div className="landing-badge">NAR Web Server</div>
        <h1 className="landing-title">
          DGAT Spatial Protein Inference &amp; Tissue Compartment Analysis
        </h1>
        <p className="landing-subtitle">
          Deep learning prediction of surface protein abundance from spatial
          transcriptomics data using the Dual-Graph Attention Network (DGAT),
          paired with interactive tissue organization and region comparison tools.
        </p>

        {/* REQUIRED NAR FREE-ACCESS STATEMENT */}
        <div className="nar-statement-box" role="note" aria-label="Access statement">
          <p className="nar-statement-text">
            <strong>
              This website is free and open to all users and there is no login requirement.
            </strong>
          </p>
        </div>

        {/* Primary Calls to Action */}
        <div className="landing-actions">
          <Link to="/submission" className="btn-primary btn-link">
            Predict Proteins
          </Link>
          <Link to="/explore" className="btn-secondary btn-link">
            Explore Model
          </Link>
          <Link to="/analyze" className="btn-secondary btn-link">
            Analyze Results
          </Link>
        </div>
      </section>

      {/* Quick Overview Cards */}
      <section className="landing-features">
        <div className="feature-card">
          <h3>🧬 Spatial Inference</h3>
          <p>
            Upload a <code>.h5ad</code> spatial transcriptomics dataset and run
            pretrained DGAT inference to predict a targeted 31-protein panel
            across tissue spots.
          </p>
        </div>

        <div className="feature-card">
          <h3>🔖 Bookmarkable Jobs</h3>
          <p>
            Every submission receives a unique job ID and a bookmarkable status
            link showing real-time progress: queued, processing, completed, or
            failed.
          </p>
        </div>

        <div className="feature-card">
          <h3>🔒 Private &amp; Open</h3>
          <p>
            No registration or email is required. Uploaded files remain private
            and are uploaded securely via short-lived direct-to-storage tokens.
          </p>
        </div>
      </section>
    </div>
  );
}