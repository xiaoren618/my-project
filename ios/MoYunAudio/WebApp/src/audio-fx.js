/**
 * 音频增强链路（人声增强 EQ + 压缩器、静音跳过检测、章节 WAV 拼接导出）
 */

/** 在 Web Audio 上下文中创建可实时开关的人声增强滤波链 */
export function createVoiceBoostChain(audioCtx) {
  const input = audioCtx.createGain();
  const highpass = audioCtx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = 100;

  const presence = audioCtx.createBiquadFilter();
  presence.type = 'peaking';
  presence.frequency.value = 2800;
  presence.Q.value = 1.1;
  presence.gain.value = 0; // 默认关闭（旁路）

  const compressor = audioCtx.createDynamicsCompressor();
  compressor.threshold.value = -24;
  compressor.knee.value = 18;
  compressor.ratio.value = 1; // 默认旁路
  compressor.attack.value = 0.005;
  compressor.release.value = 0.16;

  input.connect(highpass);
  highpass.connect(presence);
  presence.connect(compressor);

  return {
    input,
    output: compressor,
    setEnabled(enabled) {
      const now = audioCtx.currentTime;
      presence.gain.setTargetAtTime(enabled ? 4.5 : 0, now, 0.04);
      compressor.ratio.setTargetAtTime(enabled ? 4 : 1, now, 0.04);
    }
  };
}

/** 将多声道 Float32 PCM 编码为标准 16-bit PCM WAV ArrayBuffer（纯函数可单测） */
export function encodePcmToWav(channels, sampleRate) {
  const numChannels = Math.max(1, channels.length);
  const frameCount = channels[0]?.length || 0;
  const bytesPerSample = 2;
  const dataSize = frameCount * numChannels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < frameCount; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i] || 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return buffer;
}

/**
 * 对 AudioBuffer 进行原地有效响度均衡（RMS Normalization + tanh 软限幅防破音）
 * 将偏轻音色（如 Fish · AD学姐 -27.6 dBFS）自动抬升至与晓晓一致（约 -16.5 dBFS）
 */
export function normalizeAudioBuffer(audioBuffer, targetRms = 0.15, maxGain = 4.5) {
  if (!audioBuffer || typeof audioBuffer.numberOfChannels !== 'number') return 1.0;
  const numCh = audioBuffer.numberOfChannels;
  let sumSq = 0;
  let activeCount = 0;

  for (let ch = 0; ch < numCh; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > 0.004) {
        sumSq += a * a;
        activeCount += 1;
      }
    }
  }
  if (activeCount < 100) return 1.0;
  const activeRms = Math.sqrt(sumSq / activeCount);
  if (activeRms < 0.001) return 1.0;

  const gain = Math.max(0.85, Math.min(maxGain, targetRms / activeRms));
  if (Math.abs(gain - 1.0) < 0.08) return 1.0;

  const knee = 0.88;
  const headroom = 0.08;
  for (let ch = 0; ch < numCh; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      let s = data[i] * gain;
      const abs = Math.abs(s);
      if (abs > knee) {
        s = Math.sign(s) * (knee + headroom * Math.tanh((abs - knee) / headroom));
      }
      data[i] = Math.max(-0.98, Math.min(0.98, s));
    }
  }
  return gain;
}

/** 合并多个 AudioBuffer（默认单声道输出，句间插入自然停顿）并导出为 WAV Blob */
export function mergeAudioBuffersToWav(audioBuffers, targetSampleRate = 24000, gapMs = 220) {
  const gapFrames = Math.round((targetSampleRate * gapMs) / 1000);
  const chunks = [];
  let totalFrames = 0;

  for (let idx = 0; idx < audioBuffers.length; idx++) {
    const ab = audioBuffers[idx];
    if (!ab) continue;
    const mono = ab.getChannelData(0);
    let data = mono;
    if (ab.sampleRate !== targetSampleRate) {
      const ratio = ab.sampleRate / targetSampleRate;
      const newLen = Math.max(1, Math.round(mono.length / ratio));
      data = new Float32Array(newLen);
      for (let i = 0; i < newLen; i++) {
        data[i] = mono[Math.min(mono.length - 1, Math.floor(i * ratio))];
      }
    }
    chunks.push(data);
    totalFrames += data.length;
    if (idx < audioBuffers.length - 1) totalFrames += gapFrames;
  }

  const merged = new Float32Array(totalFrames);
  let pos = 0;
  for (let idx = 0; idx < chunks.length; idx++) {
    merged.set(chunks[idx], pos);
    pos += chunks[idx].length;
    if (idx < chunks.length - 1) pos += gapFrames;
  }

  return new Blob([encodePcmToWav([merged], targetSampleRate)], { type: 'audio/wav' });
}
