import js from "@eslint/js";
import globals from "globals";
import { defineConfig } from "eslint/config";

export default defineConfig([
    {
        files: ["**/*.{js,mjs,cjs}"],
        plugins: { js },
        extends: ["js/recommended"],
        languageOptions: { globals: globals.node },
        rules: {
            "curly": ["warn"],
            "default-case-last": ["warn"],
            "eqeqeq": ["error"],
            "no-await-in-loop": ["error"],
            "no-constant-condition": ["error"],
            "no-control-regex": ["off"],
            "no-duplicate-imports": ["error"],
            "no-empty": ["warn"],
            "no-self-compare": ["error"],
            "no-unreachable-loop": ["error"],
            "no-unused-vars": ["warn", {caughtErrors: "none"}],
            "no-use-before-define": ["error", {allowNamedExports: true}],
            "no-useless-assignment": ["off"],
            "no-useless-escape": ["warn"],
            "no-var": ["error"],
            "prefer-const": ["error"],
            "require-atomic-updates": ["error"],
            "valid-typeof": ["error"],
        }
    },
    {
        files: ["**/*.{js,mjs,cjs}"],
        ignores: ["extra/radio/js/jquery.js"],
        rules: {
            "block-spacing": ["error", "always"],
        }
    },
]);
