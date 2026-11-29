export interface VoiceActivityMeter {
  sample: () => number;
}

/**
 * Computes a normalized voice activity level (0-120 scale, calibrated to match
 * the 0-100 micSensitivity slider with default 25) by combining human speech
 * band energy (85 Hz - 4000 Hz) and time-domain RMS amplitude.
 */
export function createVoiceActivityMeter(analyser: AnalyserNode): VoiceActivityMeter {
  const freqData = new Uint8Array(analyser.frequencyBinCount);
  const timeData = new Uint8Array(analyser.fftSize);
  const sampleRate = analyser.context?.sampleRate || 48000;
  const binHz = sampleRate / analyser.fftSize;
  const minSpeechBin = Math.max(1, Math.floor(85 / binHz));
  const maxSpeechBin = Math.min(freqData.length - 1, Math.ceil(4000 / binHz));
  const speechBinCount = Math.max(1, maxSpeechBin - minSpeechBin + 1);

  return {
    sample: () => {
      analyser.getByteFrequencyData(freqData);
      analyser.getByteTimeDomainData(timeData);

      // Speech-band frequency mean (85 Hz - 4000 Hz) avoids diluting voice across ultrasonic bins
      let speechSum = 0;
      for (let i = minSpeechBin; i <= maxSpeechBin; i++) {
        speechSum += freqData[i];
      }
      const speechBandAvg = speechSum / speechBinCount;
      const speechBandScore = (speechBandAvg / 255) * 140;

      // Time-domain RMS reacts immediately to speech transients and syllables
      let sumSquares = 0;
      for (let i = 0; i < timeData.length; i++) {
        const centered = (timeData[i] - 128) / 128;
        sumSquares += centered * centered;
      }
      const rms = Math.sqrt(sumSquares / timeData.length);
      const rmsScore = Math.min(120, rms * 850);

      // Gate out pure sub-85Hz rumble/desk thumps while preserving responsive speech detection
      return speechBandScore > 8
        ? rmsScore * 0.5 + speechBandScore * 0.5
        : speechBandScore;
    },
  };
}
