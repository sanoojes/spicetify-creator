import { writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";

import { version } from "@package.json" with { type: "json" };

import type { Options } from "@/create";
import type {
  FrameworkTemplate,
  IntersectionTemplate,
  LinterTemplate,
  PackageJSON,
  PackageSlice,
} from "@/create/types/package";
import { mkdirp } from "@/utils/fs";

const FRAMEWORKS: FrameworkTemplate = {
  react: {
    dependencies: {
      react: "^18.3.1",
      "react-dom": "^18.3.1",
    },
    devDependencies: {
      "@types/react": "^18.3.27",
      "@types/react-dom": "^18.3.7",
    },
  },
  vanilla: {},
};

const LINTERS: LinterTemplate = {
  eslint: {
    scripts: {
      lint: "eslint .",
    },
    devDependencies: {
      "@eslint/css": "^2.0.1",
      "@eslint/js": "^10.0.1",
      eslint: "^10.16.0",
      globals: "^17.15.0",
      jiti: "^2.7.0",
    },
  },
  biome: {
    scripts: {
      lint: "biome check --write .",
    },
    devDependencies: {
      "@biomejs/biome": "2.6.10",
    },
  },
  oxlint: {
    scripts: {
      lint: "oxlint",
      "lint:fix": "oxlint --fix",
    },
    devDependencies: {
      oxlint: "^1.97.0",
    },
  },
};

const INTERSECTIONS: IntersectionTemplate = {
  reactEslint: {
    condition: (options) => options.framework === "react" && options.linter === "eslint",
    devDependencies: {
      "eslint-plugin-react": "^7.37.5",
    },
  },
  tsEslint: {
    condition: (options) => options.language === "ts" && options.linter === "eslint",
    devDependencies: {
      "typescript-eslint": "^8.74.0",
    },
  },
};

export function createPackageJSON(options: Options): PackageJSON {
  const result: PackageJSON = {
    name: options.name,
    description: `A Spicetify ${options.template} created with @spicemod/creator`,
    version: "0.0.1",
    type: "module",
    private: true,
    imports: {
      "#/*": "./src/*",
    },
    scripts: {
      dev: "vite dev",
      build: "vite build",
      preview: "sc preview --build",
      "preview:clear": "sc preview --clear",
      manifest: "sc manifest",
      "manifest:check": "sc manifest --check",
      "update-types": "sc update-types",
      "clean-spice": "sc clean-spicetify --all",
    },
    dependencies: {},
    devDependencies: {
      "@spicemod/creator": `^${version}`,
      vite: "^8.4.0",
    },
  };

  if (options.language === "ts") {
    result.scripts = {
      ...result.scripts,
      typecheck: "tsc -b --noEmit",
    };
    result.devDependencies = {
      ...result.devDependencies,
      typescript: "^6",
      "@types/node": "^26.6.11",
      ...(options.packageManager === "bun" ? { "@types/bun": "^1.4.5" } : {}),
    };
  }

  const slices: (PackageSlice | undefined)[] = [
    FRAMEWORKS[options.framework],
    LINTERS[options.linter],
  ];

  Object.values(INTERSECTIONS).forEach((intersection) => {
    if (intersection.condition(options)) {
      slices.push(intersection);
    }
  });

  slices.forEach((slice) => {
    if (!slice) return;

    for (const key of ["scripts", "dependencies", "devDependencies"] as const) {
      if (slice[key]) {
        result[key] = { ...result[key], ...slice[key] };
      }
    }
  });

  return result;
}

export function writePackageJSON(packageJSON: PackageJSON, targetDir: string): void {
  try {
    mkdirp(targetDir);
    const data = `${JSON.stringify(packageJSON, null, 2)}\n`;
    const filePath = join(targetDir, "package.json");
    writeFileSync(filePath, data, "utf8");
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    throw new Error(`Failed to write package.json: ${message}`, { cause: e });
  }
}

const MAX_PACKAGE_NAME_LENGTH = 214;
const PACKAGE_SEGMENT_RE = /^[a-z0-9][a-z0-9._-]*$/;
const RESERVED_NPM_NAMES = new Set([
  "node_modules",
  "favicon.ico",
  ...builtinModules.map((mod) => mod.replace(/^node:/, "").toLowerCase()),
]);

export function validateProjectName(name: string | undefined) {
  if (!name || !name.trim().length) return "Project name is required";

  if (name.length > MAX_PACKAGE_NAME_LENGTH) {
    return `Invalid project name (must be at most ${MAX_PACKAGE_NAME_LENGTH} characters)`;
  }

  if (name.includes("*")) {
    return "Invalid project name (must not contain '*')";
  }

  if (name.startsWith("@")) {
    const slashIdx = name.indexOf("/");
    if (slashIdx <= 1 || slashIdx === name.length - 1 || name.indexOf("/", slashIdx + 1) !== -1) {
      return "Invalid project name (scoped names must be '@scope/name')";
    }
    const scope = name.slice(1, slashIdx);
    const pkg = name.slice(slashIdx + 1);
    if (!PACKAGE_SEGMENT_RE.test(scope) || !PACKAGE_SEGMENT_RE.test(pkg)) {
      return "Invalid project name (must be lowercase, URL-friendly, and not start with '.' or '_')";
    }
    return undefined;
  }

  if (!PACKAGE_SEGMENT_RE.test(name)) {
    return "Invalid project name (must be lowercase, URL-friendly, and not start with '.' or '_')";
  }

  if (RESERVED_NPM_NAMES.has(name)) {
    return `Invalid project name ("${name}" is a reserved npm or Node.js name)`;
  }

  return undefined;
}
