# Parallel mempool passes

`BLI_task_parallel_mempool` runs BMesh's parallel passes (the selection flush, select all, normals and others). In the
module it is the larger part of an Edit Mode click on a dense mesh: on a 251,001-vertex grid, `view3d.select` takes
about 26 ms, of which `EDBM_selectmode_flush` takes about 20. Desktop Blender clicks the same grid in about 21 ms
with X-ray.

## Where the time goes

Blender's implementation gives each task a thread-safe iterator (`mempool_iter_threadsafe_create`). The tasks take
the pool's chunks one at a time through an atomic step and walk each chunk element by element, skipping freed ones.
In WASM the walk itself dominates: the page's thread spends most of the flush inside `mempool_iter_threadsafe_step`.

## What was tried

A port override gathered the pool's elements in one plain `BLI_mempool_iter` walk, then ran contiguous ranges through
`threading::parallel_for` with per-task copies of the settings' chunk (init, reduce, free as Blender's). Measured A/B
(5 interleaved runs each, page timings) it did not pay: the serial gathering walk alone cost about 10 ms of the
19 ms flush, and the click got no faster (26.1 ms before, 30.2 after). It was dropped.

## The idea for upstream

Split the pool by its chunks without walking it: count the chunks (the pool's chunk list, or `totused / pchunk`),
hand each task a contiguous run of chunks, and let each task walk only its own chunks' elements. No atomic step per
chunk and no serial pass over the elements. Each task keeps its own copy of the user data chunk, reduced and freed
after, as now. Below a size threshold (Blender's callers use `BM_THREAD_LIMIT`, 10,000 elements) the plain serial
iteration stays.

This needs the pool's internals (`BLI_mempool.cc`), so it belongs in Blender, not in a seam. Whether desktop Blender
gains too is open: there the per-chunk atomic step is cheap, so profile a desktop click on a dense mesh first.
