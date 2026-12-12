import { env, pipeline } from '@huggingface/transformers';

type InitMessage = {
  type: 'init';
  hfModelRootUrl: string;
  ortBaseUrl: string;
};

type TranscribeMessage = {
  type: 'transcribe';
  id: number;
  pcm16k: Float32Array;
};

type DisposeMessage = {
  type: 'dispose';
};

type WorkerRequest = InitMessage | TranscribeMessage | DisposeMessage;

let transcriberPromise: Promise<any> | null = null;
let transcriberInstance: any = null;

async function ensureTranscriber(hfModelRootUrl: string, ortBaseUrl: string) {
  if (transcriberInstance) return transcriberInstance;
  if (transcriberPromise) return transcriberPromise;

  const normalizedHfRoot = hfModelRootUrl.endsWith('/')
    ? hfModelRootUrl
    : `${hfModelRootUrl}/`;
  const normalizedOrt = ortBaseUrl.endsWith('/')
    ? ortBaseUrl
    : `${ortBaseUrl}/`;

  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.useBrowserCache = false;
  env.useWasmCache = true;
  env.localModelPath = normalizedHfRoot;

  if (env.backends?.onnx?.wasm) {
    env.backends.onnx.wasm.wasmPaths = {
      mjs: `${normalizedOrt}ort-wasm-simd-threaded.mjs`,
      wasm: `${normalizedOrt}ort-wasm-simd-threaded.wasm`,
    };
    env.backends.onnx.wasm.numThreads = 1;
    env.backends.onnx.wasm.proxy = false;
  }

  transcriberPromise = pipeline(
    'automatic-speech-recognition',
    'onnx-community/whisper-base.en',
    {
      device: 'wasm',
      dtype: 'q8',
      local_files_only: true,
    },
  )
    .then((inst) => {
      transcriberInstance = inst;
      return inst;
    })
    .catch((err) => {
      transcriberPromise = null;
      throw err;
    });

  return transcriberPromise;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'init') {
    try {
      await ensureTranscriber(msg.hfModelRootUrl, msg.ortBaseUrl);
      self.postMessage({ type: 'ready' });
    } catch (err: any) {
      self.postMessage({
        type: 'error',
        message: err?.message || 'Failed to initialize offline Whisper model.',
      });
    }
    return;
  }

  if (msg.type === 'transcribe') {
    try {
      const pipe = await transcriberPromise;
      if (!pipe) {
        throw new Error('Offline Whisper worker not initialized.');
      }
      const out = await pipe(msg.pcm16k, {
        language: 'english',
        task: 'transcribe',
      });
      const text =
        out && typeof out.text === 'string'
          ? out.text.trim()
          : Array.isArray(out) && out[0]?.text
            ? String(out[0].text).trim()
            : '';
      self.postMessage({
        type: 'result',
        id: msg.id,
        text,
      });
    } catch (err: any) {
      self.postMessage({
        type: 'result',
        id: msg.id,
        text: '',
        error: err?.message || 'Whisper transcription failed.',
      });
    }
    return;
  }

  if (msg.type === 'dispose') {
    try {
      await transcriberInstance?.dispose?.();
    } catch {
      // ignore
    }
    transcriberInstance = null;
    transcriberPromise = null;
    self.postMessage({ type: 'disposed' });
  }
};
