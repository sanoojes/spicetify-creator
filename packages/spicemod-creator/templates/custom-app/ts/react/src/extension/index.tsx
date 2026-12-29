import "#/extension/app.css";
import { createRoot } from "react-dom/client";
import Onboarding from "#/components/Onboarding";

let cleanup: (() => void) | undefined;

function main() {
  const container = document.createElement("div");
  container.dataset.scOnboarding = "{{project-name}}";
  document.body.appendChild(container);

  const root = createRoot(container);
  root.render(<Onboarding projectName="{{project-name}}" />);

  cleanup = () => {
    root.unmount();
    container.remove();
  };
}

main();

if (import.meta.hot) {
  import.meta.hot.accept();
  import.meta.hot.dispose(() => {
    cleanup?.();
  });
}
