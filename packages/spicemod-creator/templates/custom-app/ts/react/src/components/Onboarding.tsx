import { useState } from "react";

interface OnboardingProps {
  projectName: string;
}

export default function Onboarding({ projectName }: OnboardingProps) {
  const [visible, setVisible] = useState(true);

  if (!visible) return null;

  return (
    <div className="sc-onboarding-overlay" onClick={() => setVisible(false)}>
      <div className="sc-onboarding-card" onClick={(e) => e.stopPropagation()}>
        <h2 className="sc-onboarding-title">{projectName}</h2>
        <p className="sc-onboarding-text">
          Edit <code>{"src/extension/index.{{entry-ext}}"}</code> or{" "}
          <code>{"src/app.{{entry-ext}}"}</code>
        </p>
        <div className="sc-onboarding-actions">
          <button
            type="button"
            className="sc-onboarding-btn"
            onClick={() => setVisible(false)}
          >
            Dismiss
          </button>
          <button
            type="button"
            className="sc-onboarding-btn sc-onboarding-btn-primary"
            onClick={() => {
              Spicetify.Platform.History.push("{{project-url}}");
              setVisible(false);
            }}
          >
            Open App
          </button>
        </div>
        <div className="sc-onboarding-docs">
          <a
            className="sc-onboarding-link"
            href="{{docs-link}}"
            target="_blank"
            rel="noopener noreferrer"
          >
            Spicemod Creator Docs
          </a>
          <a
            className="sc-onboarding-link"
            href="{{spicetify-dev-link}}"
            target="_blank"
            rel="noopener noreferrer"
          >
            Spicetify Dev Docs
          </a>
        </div>
      </div>
    </div>
  );
}
