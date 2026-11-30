# Bugs

Known bugs, as found by the project owner or contributors. Each entry says what fails, where, and the error it shows.

## Open

### Sea anemone file fails on WebGL 2 and WebGPU

- WebGL 2: the viewport's shaders look broken, and F12 render fails with `Render failed: the shader of material
  "__world Water" did not compile: FRAGMENT SHADER ERROR: 0:305: '*' : syntax error`.
- WebGPU: F12 render fails with the same error, `Render failed: the shader of material "__world Water" did not compile:
  FRAGMENT SHADER ERROR: 0:305: '*' : syntax error`.
