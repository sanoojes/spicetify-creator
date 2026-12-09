import styles from "#/css/app.module.css";
import { useState } from "react";

export default function App() {
  const [count, setCount] = useState(0);

  return (
    <div className={styles.container}>
      <h1 className={styles.title}>{"{{project-name}}"}</h1>

      <div className={styles.card}>
        <button
          type="button"
          className={styles.button}
          onClick={() => setCount((prev) => prev + 1)}
        >
          count is {count}
        </button>
        <p className={styles.hint}>
          Edit <code>{"src/app.{{entry-ext}}"}</code> and save to test HMR
        </p>
      </div>

      <div className={styles.docs}>
        <p className={styles.docsLabel}>Click on the links to learn more</p>
        <div className={styles.links}>
          <a
            className={styles.docsLink}
            href="{{docs-link}}"
            target="_blank"
            rel="noopener noreferrer"
          >
            Spicemod Creator Docs
          </a>
          <a
            className={styles.docsLink}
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
