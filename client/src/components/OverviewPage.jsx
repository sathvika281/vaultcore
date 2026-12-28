import { DocumentIllustration } from './Icons.jsx';

function OverviewPage({ onOpenUpload }) {
  return (
    <section className="home-hero" aria-label="Welcome to SecureDocs">
      <div className="home-aura" aria-hidden="true" />
      <div className="home-illustration-wrap">
        <DocumentIllustration size="lg" />
      </div>
      <h1 className="home-title">
        Your documents. <span className="home-accent">Your control.</span>
      </h1>
      <p className="home-desc">
        A simple and secure way to manage, share and protect your important files.
      </p>
      <button
        type="button"
        className="btn btn-primary btn-lg"
        onClick={() => onOpenUpload('single')}
      >
        Upload Document
      </button>
    </section>
  );
}

export default OverviewPage;
