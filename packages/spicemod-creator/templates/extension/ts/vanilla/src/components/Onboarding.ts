export function initOnboarding(projectName: string): () => void {
  const overlay = document.createElement("div");
  overlay.className = "sc-onboarding-overlay";

  overlay.innerHTML = `
    <div class="sc-onboarding-card">
      <h2 class="sc-onboarding-title"></h2>
      <p class="sc-onboarding-text">Edit <code>src/app.{{entry-ext}}</code> to get started.</p>
      <div class="sc-onboarding-actions">
        <button type="button" class="sc-onboarding-btn sc-onboarding-btn-primary" data-dismiss>
          Dismiss
        </button>
      </div>
      <div class="sc-onboarding-docs">
        <a class="sc-onboarding-link" href="{{docs-link}}" target="_blank" rel="noopener noreferrer">
          Spicemod Creator Docs
        </a>
        <a class="sc-onboarding-link" href="{{spicetify-dev-link}}" target="_blank" rel="noopener noreferrer">
          Spicetify Dev Docs
        </a>
      </div>
    </div>
  `;

  const titleEl = overlay.querySelector(".sc-onboarding-title");
  if (titleEl) titleEl.textContent = projectName;

  const dismiss = () => overlay.remove();

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) dismiss();
  });
  overlay.querySelector("[data-dismiss]")?.addEventListener("click", dismiss);

  document.body.prepend(overlay);

  return dismiss;
}
