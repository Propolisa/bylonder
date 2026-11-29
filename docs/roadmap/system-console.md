# System Console

Planned: Window > Toggle System Console (`wm.console_toggle`) opens an in-app console, as Blender's does on Windows.
The menu entry exists; the operator is not registered yet, so it does nothing.

## What it would show

- The module's stdout and stderr: Blender's CLOG output, render job lines and C `printf`, captured where the WASI
  runtime writes file descriptors 1 and 2.
- The browser console's messages from the page and its workers (warnings and errors at least), forwarded with their
  source.
- Each line tagged by source (module, page, worker name) and level, with a level filter and a Copy action.

## What exists today

- Info editor: Blender's reports (operators run, warnings, errors), as in desktop Blender.
- Python Console editor: Blender's interactive console and `print()` output.

## Shape

One capture module that buffers lines from both sources from page load (so early startup output is kept), and a
window or area that draws them. The capture costs nothing while the console is closed beyond the bounded buffer.
