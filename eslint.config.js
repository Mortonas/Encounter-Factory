import js from "@eslint/js";
import ts from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
import react from "eslint-plugin-react";

export default [
  {
    ignores: [
      ".agents/**", ".claude/**", ".venv/**", "node_modules/**", "dist/**", "coverage/**",
      "Generated/**", "Reports/**", "scratch/**", "storage/**", "artifacts/**", "test_dir/**"
    ]
  },
  {
    files: ["**/*.{js,mjs}"],
    ...js.configs.recommended,
    languageOptions: { globals: { console: "readonly", process: "readonly", Buffer: "readonly" } }
  },
  {
    files: ["**/*.{ts,tsx}"],
    plugins: {
      "@typescript-eslint": ts,
      "react": react,
    },
    languageOptions: {
      parser: tsParser,
      globals: {
        Buffer: "readonly",
        window: "readonly",
        document: "readonly",
        fetch: "readonly",
        console: "readonly",
        alert: "readonly",
        process: "readonly",
        setTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
      },
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    rules: {
      "no-undef": "off",
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": ["warn", { "argsIgnorePattern": "^_", "varsIgnorePattern": "^_" }],
      "max-lines": ["warn", {
        "max": 500, 
        "skipBlankLines": true, 
        "skipComments": true 
      }],
      "max-lines-per-function": ["warn", { 
        "max": 100, 
        "skipBlankLines": true, 
        "skipComments": true 
      }],
      "react/jsx-key": "error",
    },
  },
  // Guardrails for AI agents. Messages say how to fix the problem because agents read lint output.
  // Pre-existing violations are baselined in eslint-suppressions.json; new ones fail lint.
  {
    files: ["src/**/*.{ts,tsx}", "server/**/*.ts", "server.ts"],
    // Tests and test-only support modules (imported exclusively by *.test.* files) are exempt.
    ignores: [
      "**/*.test.{ts,tsx}", "**/*.fixture.ts",
      "server/combat/fixture.ts", "server/combat/flowFixture.ts", "server/combat/testing/**",
    ],
    rules: {
      "no-restricted-syntax": ["error",
        {
          selector: "TSAsExpression > TSAnyKeyword",
          message: "`as any` disables type checking. For external/AI/API data, parse it with the matching Zod schema in server/types.ts and use the inferred type. Otherwise type the value as `unknown` and narrow it with a type guard (`typeof`, `in`, `Array.isArray`).",
        },
        {
          selector: "TSAsExpression[expression.type='TSAsExpression'][expression.typeAnnotation.type='TSUnknownKeyword']",
          message: "`as unknown as T` forces a type and hides real mismatches. Parse the value with a Zod schema from server/types.ts, or fix the source type so no cast is needed.",
        },
        {
          selector: "TSNonNullExpression",
          message: "Non-null assertion `!` crashes at runtime if the value is missing. Handle the missing case: an early return, `if (!x) throw new Error('<what was expected>')`, optional chaining `?.`, or `??` with a real default.",
        },
      ],
    },
  },
  {
    files: ["**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": ["error",
        {
          selector: "CallExpression > MemberExpression.callee[object.name=/^(it|test|describe)$/][property.name=/^(skip|only)$/]",
          message: "`.skip`/`.only` stops other tests from running. Fix the code so this test passes. If the test itself is wrong, explain why to the user instead of skipping it.",
        },
      ],
    },
  },
];
