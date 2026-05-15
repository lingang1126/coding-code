# Coding Style

- Use Node.js built-in modules for the prototype unless a dependency is clearly worth it.
- Keep the CLI usable from `npm run ai -- <command>`.
- Keep model providers behind an adapter interface.
- Keep generated task artifacts under `.ai-dev/artifacts`.
