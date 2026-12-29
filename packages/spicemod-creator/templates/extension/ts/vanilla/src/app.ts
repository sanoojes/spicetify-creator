import "#/app.css";
import { initOnboarding } from "#/components/Onboarding";

const cleanup = initOnboarding("{{project-name}}");

if (import.meta.hot) {
  import.meta.hot.accept();
  import.meta.hot.dispose(() => {
    cleanup();
  });
}
