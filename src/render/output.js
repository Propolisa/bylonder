import { Zip, ZipPassThrough } from 'fflate';

// What a ZIP file's frames may take: its 32-bit sizes, less room for their names.
const ZIP_LIMIT = 0xffffffff - (1 << 24);

// Writes rendered frames to a file. Video goes through WebCodecs, muxed by mediabunny (MPL-2.0, used
// unmodified as a dependency); images through canvas encoding. An animation in an image format becomes a ZIP
// of numbered frames, as Blender writes one file per frame.
//   spec: outputSpec(render) from formats.js; size: even dimensions for video
//   audio: whether the video gets a sound track (for video formats with an audio codec); its sound comes with addAudio
export async function createWriter(spec, { width, height, fps, name, frames = 1, audio = false }) {
  if (spec.kind === 'image') {
    // The ZIP packed as the frames come, in blobs, which the browser keeps out of the page's memory.
    const parts = [], zip = new Zip((error, data) => parts.push(new Blob([data])));
    let only = null, size = 0;
    return {
      // A frame as its canvas, or as the files Blender's writer made of it ({ blob, suffix }: one, or one a view).
      async add(image, frame) {
        const made = Array.isArray(image) ? image : [{ blob: await image.convertToBlob({ type: spec.mime, quality: spec.quality }), suffix: `.${spec.ext}` }];
        for (const { blob, suffix } of made) {
          const filename = `${name}${String(frame).padStart(4, '0')}${suffix}`;
          if (frames === 1 && made.length === 1) return void (only = { blob, filename });
          if ((size += blob.size) > ZIP_LIMIT) throw Error('the frames take more than the 4 GB a ZIP file holds: render fewer at a time');
          const entry = new ZipPassThrough(filename);
          zip.add(entry);
          entry.push(new Uint8Array(await blob.arrayBuffer()), true);
        }
      },
      async finish() {
        if (only) return only;
        zip.end();
        return { blob: new Blob(parts, { type: 'application/zip' }), filename: name + '.zip' };
      },
      cancel() {},
    };
  }
  const mb = await import('mediabunny');
  const format = { MPEG4: () => new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), QUICKTIME: () => new mb.MovOutputFormat({ fastStart: 'in-memory' }), MKV: () => new mb.MkvOutputFormat(), WEBM: () => new mb.WebMOutputFormat() }[spec.container]();
  const bitrate = typeof spec.bitrate === 'number' ? spec.bitrate : mb[spec.bitrate];
  if (!(await mb.canEncodeVideo(spec.codec, { width, height, bitrate }))) throw Error(`This browser cannot encode ${spec.codec.toUpperCase()} at ${width} x ${height}. Pick another codec in Properties > Output > Encoding.`);
  const target = new mb.BufferTarget();
  const output = new mb.Output({ format, target });
  const source = new mb.VideoSampleSource({ codec: spec.codec, bitrate, latencyMode: spec.latencyMode, keyFrameInterval: Math.max(1, spec.gopsize) / fps, sizeChangeBehavior: 'deny' });
  output.addVideoTrack(source, { frameRate: fps });
  const sound = audio && spec.audio && await audioTrack(mb, output, spec);
  await output.start();
  let index = 0;
  return {
    // The frame is consumed: callers must not use it afterwards.
    async add(videoFrame) {
      const sample = new mb.VideoSample(videoFrame, { timestamp: index / fps, duration: 1 / fps });
      index++;
      try { await source.add(sample); } finally { sample.close(); videoFrame.close(); }
    },
    // The sound, { samples: Float32Array[] per channel, sampleRate }, once for the whole video.
    async addAudio(mix) { await sound?.(mix); },
    async finish() {
      await output.finalize();
      return { blob: new Blob([target.buffer], { type: spec.mime }), filename: `${name}.${spec.ext}` };
    },
    async cancel() { await output.cancel().catch(() => {}); },
  };
}

// The video's sound track as the output's audio settings ask (spec.audio), and what adds the sound to it: its codec
// and bitrate, mixed to their channels and sample rate at their volume. Fails when the browser cannot encode them.
async function audioTrack(mb, output, spec) {
  const { codec, bitrate, channels, rate, volume } = spec.audio;
  if (!(await mb.canEncodeAudio(codec, { numberOfChannels: channels, sampleRate: rate, bitrate }))) throw Error(`This browser cannot encode ${codec.toUpperCase()} audio with ${channels} channels at ${rate} Hz. Change Properties > Output > Encoding > Audio.`);
  const source = new mb.AudioBufferSource({ codec, bitrate });
  output.addAudioTrack(source);
  return async ({ samples, sampleRate }) => {
    const mix = new AudioBuffer({ length: samples[0].length, numberOfChannels: samples.length, sampleRate });
    samples.forEach((channel, i) => mix.copyToChannel(channel, i));
    const context = new OfflineAudioContext(channels, Math.ceil(mix.duration * rate), rate);
    const node = new AudioBufferSourceNode(context, { buffer: mix }), gain = new GainNode(context, { gain: volume });
    node.connect(gain).connect(context.destination);
    node.start();
    await source.add(await context.startRendering());
  };
}
