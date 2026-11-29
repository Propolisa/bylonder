// A recovery file written off the page's thread (recovery.js): { directory, name, bytes }, the directory a handle of the
// place's recovery area (OPFS or a folder on disk).
onmessage = async ({ data: { directory, name, bytes } }) => {
  const writer = await (await directory.getFileHandle(name, { create: true })).createWritable();
  try {
    await writer.write(bytes);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
};
