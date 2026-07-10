// Loaded via bunfig.toml [test].preload BEFORE any test file or module under
// test is evaluated. Forces a deterministic CORE_URL so the suite is hermetic:
// it must pass identically whether or not the developer's shell (or CI)
// exports PUSHTO_CORE_URL. Tests assert against this exact value.
process.env.PUSHTO_CORE_URL = 'https://core.test';
