(function (global) {
  'use strict';

  var DRY_MIX_BY_TIMBRE = {
    fork: 0.88,
    bowl: 0.84,
    bell: 0.82
  };

  var WET_BUS_CONFIG = {
    fork: { send: 0.16, preDelay: 0.014, hpf: 180, cutoff: 7500 },
    bowl: { send: 0.20, preDelay: 0.020, hpf: 160, cutoff: 5000 },
    bell: { send: 0.19, preDelay: 0.026, hpf: 160, cutoff: 4600 }
  };

  var STEREO_CHORUS_CONFIG = {
    dryGain: 0.74,
    wetGain: 0.22,
    delaySec: 0.0117,   // 11.7 ms center delay
    depthSec: 0.0016,   // +/- 1.6 ms modulation (10.1 ~ 13.3 ms), max +/- 4.7 cents Doppler on wet side only
    lfoRateHz: 0.27,    // gentle 0.27 Hz drift
    maxDelaySec: 0.05,
    hpfHz: 140,         // keep sub/low fundamentals mono-locked
    lpfHz: 5200         // smooth warm chorus band
  };

  var LN_1000 = Math.log(1000); // 6.907755... (-60 dB acoustic T60 constant)
  var TWO_STAGE_DECAY_K = {
    fork: 1.20,
    bowl: 1.45,
    bell: 1.65
  };
  var TWO_STAGE_SETTLE_FRAC = 0.12;

  var MAX_ACTIVE_VOICES = 8;
  var STRIKE_LOOKAHEAD = 0.050;
  var STOP_ALL_FADE_SECONDS = 3.3;
  var RESTRIKE_DAMP = 0.48;
  var CROSS_STRIKE_DAMP = 0.56;

  var MIN_BEAT_RATE_HZ = 0;
  var MAX_BEAT_RATE_HZ = 6.0;
  var BEAT_RATE_EPS = 0.005;
  var BEAT_DEPTH_EPS = 0.001;

  var DEFAULT_BEAT_BY_TIMBRE = {
    fork: { rate: 0.50, depth: 0.55 },
    bowl: { rate: 1.05, depth: 0.75 },
    bell: { rate: 0.75, depth: 0.72 }
  };

  var DEFAULT_SUSTAIN_LFO = {
    bowl: {
      bodyRate: 0.265,
      bodyRateMult: 1.0,
      bodyDepth: 0.062,
      overtoneRate: 0.235,
      overtoneRateMult: 1.0,
      overtoneDepth: 0.155
    }
  };

  // Structured per-timbre, per-partial beating profile (auto-managed by default, overridable via setOvertoneBeatConfig)
  var OVERTONE_BEAT_PROFILES = {
    fork: {
      f1: { scale: 1.00, maxHz: 0, depthWeight: 0.42, maxRatio: 0.42 },
      f2: { scale: 1.35, maxHz: 7.5, depthWeight: 0.50, maxRatio: 0.50 },
      f3: { scale: 1.95, maxHz: 9.0, depthWeight: 0.44, maxRatio: 0.46 },
      clang: { scale: 2.60, maxHz: 10.5, depthWeight: 0.48, maxRatio: 0.50 }
    },
    bowl: {
      b20: { scale: 1.00, maxHz: 0, depthWeight: 0.46, maxRatio: 0.46 },
      b2f: { scale: 2.10, maxHz: 8.5, depthWeight: 0.48, maxRatio: 0.50 },
      b30: { scale: 1.65, maxHz: 8.5, depthWeight: 0.48, maxRatio: 0.50 },
      b40: { scale: 2.85, maxHz: 10.5, depthWeight: 0.48, maxRatio: 0.50 },
      b50: { scale: 3.40, maxHz: 11.5, depthWeight: 0.45, maxRatio: 0.48 }
    },
    bell: {
      cav: { scale: 0.42, maxHz: 3.5, depthWeight: 0.48, maxRatio: 0.50 },
      m0: { scale: 1.00, maxHz: 0, depthWeight: 0.48, maxRatio: 0.48 },
      m_a: { scale: 0.62, maxHz: 4.5, depthWeight: 0.48, maxRatio: 0.50 },
      m_b: { scale: 1.15, maxHz: 6.5, depthWeight: 0.50, maxRatio: 0.52 },
      m1: { scaleMin: 0.55, scaleMax: 1.95, maxHz: 8.5, depthWeight: 0.52, maxRatio: 0.52 },
      m2: { scale: 2.25, maxHz: 9.0, depthWeight: 0.48, maxRatio: 0.50 },
      m3: { scale: 0.85, maxHz: 6.0, depthWeight: 0.48, maxRatio: 0.50 },
      m_c1: { scale: 1.45, maxHz: 8.0, depthWeight: 0.46, maxRatio: 0.48 },
      m4: { scale: 1.75, maxHz: 8.5, depthWeight: 0.50, maxRatio: 0.52 },
      m_c2: { scale: 2.55, maxHz: 10.0, depthWeight: 0.45, maxRatio: 0.48 },
      m5: { scale: 3.10, maxHz: 11.0, depthWeight: 0.50, maxRatio: 0.52 },
      m6: { scale: 3.40, maxHz: 11.5, depthWeight: 0.46, maxRatio: 0.48 },
      m7: { scale: 3.70, maxHz: 12.0, depthWeight: 0.46, maxRatio: 0.48 }
    }
  };

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function frac(x) {
    return x - Math.floor(x);
  }

  function phaseLockedStart(startAt, preFreq, targetCycles, earliest) {
    var f = Math.fround(preFreq);
    if (!Number.isFinite(f) || f <= 0) {
      return startAt;
    }
    var t = startAt - frac(targetCycles) / f;
    while (t < earliest) {
      t += 1 / f;
    }
    return t;
  }

  function trackedPhaseAt(item, t) {
    var seg = item.seg;
    var dt = t - seg.t;
    if (seg.tau > 0) {
      return seg.p + seg.to * dt + (seg.from - seg.to) * seg.tau * (1 - Math.exp(-dt / seg.tau));
    }
    return seg.p + seg.to * dt;
  }

  function trackedFreqAt(item, t) {
    var seg = item.seg;
    var dt = t - seg.t;
    if (seg.tau > 0) {
      return seg.to + (seg.from - seg.to) * Math.exp(-dt / seg.tau);
    }
    return seg.to;
  }

  var cachedSafetyLimiterCurve = null;

  // Zero-makeup-gain C2 transparent soft-ceiling limiter curve (exact identity for |x| <= 0.78)
  function createSafetyLimiterCurve() {
    if (cachedSafetyLimiterCurve) {
      return cachedSafetyLimiterCurve;
    }
    var size = 4096;
    var curve = new Float32Array(size);
    var knee = 0.78;
    var headroom = 0.19; // asymptotic ceiling < 0.97
    for (var i = 0; i < size; i++) {
      var x = (i * 2) / (size - 1) - 1;
      var ax = Math.abs(x);
      if (ax <= knee) {
        curve[i] = x;
      } else {
        var z = Math.min(20, (ax - knee) / headroom);
        var e2z = Math.exp(2 * z);
        var th = (e2z - 1) / (e2z + 1);
        var y = knee + headroom * th;
        curve[i] = x < 0 ? -y : y;
      }
    }
    cachedSafetyLimiterCurve = curve;
    return curve;
  }

  function scheduleTargetFade(param, targetVal, startTime, tau) {
    param.cancelScheduledValues(startTime);
    param.setTargetAtTime(targetVal, startTime, Math.max(0.003, tau));
  }

  function computeExplicitFadeTiming(fadeSeconds) {
    var safeSec = Math.max(0.05, Number(fadeSeconds) || STOP_ALL_FADE_SECONDS);
    var tau = Math.max(0.012, safeSec / LN_1000);
    var closeTau = Math.min(0.08, Math.max(0.015, tau * 0.35));
    var closeSpan = Math.min(0.65, Math.max(0.18, closeTau * 7.5));
    return {
      fadeSec: safeSec,
      tau: tau,
      closeTau: closeTau,
      span: safeSec + closeSpan
    };
  }

  function computeSizeMix(freq) {
    return clamp(Math.log(freq / 110) / Math.log(750 / 110), 0, 1);
  }

  function computeEffectiveSizeMix(freq, bodyShift) {
    return clamp(computeSizeMix(freq) - (bodyShift || 0) * 0.58, 0, 1);
  }

  function computeBodyTauMult(bodyShift) {
    return 1 + (bodyShift || 0) * 0.18;
  }

  function computeFreqDecayMult(freq, timbre) {
    var f = clamp(Number(freq) || 432, 40, 1024);
    if (timbre === 'fork') {
      return clamp(Math.pow(432 / f, 0.28), 0.66, 1.32);
    }
    if (timbre === 'bowl') {
      return clamp(Math.pow(432 / f, 0.25), 0.68, 1.28);
    }
    return clamp(Math.pow(432 / f, 0.26), 0.66, 1.30);
  }

  function computeBodyBeatMult(bodyShift) {
    return Math.pow(0.72, bodyShift || 0);
  }

  function airRolloff(freq) {
    return clamp((15000 - freq) / 4200, 0, 1);
  }

  function sustainWarmthRolloff(freq) {
    if (freq <= 700) {
      return 1;
    }
    return 1 / (1 + Math.pow((freq - 700) / 1450, 2.0));
  }

  function computeCavityWeight(freq, bodyShift) {
    var b = bodyShift || 0;
    var lowFloor = b > 0 ? lerp(160, 95, b) : 160;
    var base = clamp((freq - lowFloor) / 140, 0, 1) * clamp((760 - freq) / 260, 0, 1);
    var scale = Math.pow(1.65, b);
    return clamp(base * scale, 0, b > 0 ? 1.85 : 1);
  }

  function configureMobileAudioSession() {
    try {
      if (global.navigator && global.navigator.audioSession && 'type' in global.navigator.audioSession) {
        if (global.navigator.audioSession.type !== 'playback') {
          global.navigator.audioSession.type = 'playback';
        }
      }
    } catch (e) {
      // Ignore unsupported audioSession errors
    }
  }

  function createSeededRandom(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul ? Math.imul(a ^ (a >>> 15), 1 | a) : ((a ^ (a >>> 15)) * (1 | a)) | 0;
      t = (t + (Math.imul ? Math.imul(t ^ (t >>> 7), 61 | t) : ((t ^ (t >>> 7)) * (61 | t)) | 0)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function pinStereoNode(node) {
    node.channelCount = 2;
    node.channelCountMode = 'explicit';
    node.channelInterpretation = 'speakers';
    return node;
  }

  function createStereoPanner(ctx, panValue) {
    if (typeof ctx.createStereoPanner === 'function') {
      var panner = ctx.createStereoPanner();
      panner.pan.value = clamp(panValue, -1, 1);
      return panner;
    }
    return ctx.createGain();
  }

  function createNoiseBuffer(ctx, durationSeconds) {
    var length = Math.max(1, Math.floor(ctx.sampleRate * durationSeconds));
    var buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    var data = buffer.getChannelData(0);
    var rng = createSeededRandom(0x5A17E9B3);
    var fadeSamples = Math.min(Math.floor(length / 2), Math.floor(ctx.sampleRate * 0.004));
    for (var i = 0; i < length; i++) {
      var sample = rng() * 2 - 1;
      if (fadeSamples > 0) {
        if (i < fadeSamples) {
          sample *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeSamples));
        } else if (i >= length - fadeSamples) {
          var tailIdx = length - 1 - i;
          sample *= 0.5 * (1 - Math.cos((Math.PI * tailIdx) / fadeSamples));
        }
      }
      data[i] = sample;
    }
    if (length > 0) {
      data[0] = 0;
      data[length - 1] = 0;
    }
    return buffer;
  }

  // Seamless looping pink-tinted rim-friction noise buffer (4.0s, 0.20s cosine crossfade)
  function createLoopingFrictionBuffer(ctx, durationSeconds) {
    var sr = ctx.sampleRate;
    var length = Math.max(1024, Math.floor(sr * durationSeconds));
    var xfadeLen = Math.min(Math.floor(length / 4), Math.floor(sr * 0.20));
    var totalGen = length + xfadeLen;
    var raw = new Float32Array(totalGen);
    var rng = createSeededRandom(0xB071F21C);

    // Paul Kellet pink-noise approximation (warm organic friction whisper)
    var b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (var i = 0; i < totalGen; i++) {
      var white = rng() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.08;
      b6 = white * 0.115926;
    }

    var buffer = ctx.createBuffer(1, length, sr);
    var out = buffer.getChannelData(0);
    for (var j = 0; j < length; j++) {
      if (j < xfadeLen) {
        var t = j / xfadeLen;
        var wIn = Math.sin(t * Math.PI * 0.5);
        var wOut = Math.cos(t * Math.PI * 0.5);
        out[j] = raw[j] * wIn + raw[length + j] * wOut;
      } else {
        out[j] = raw[j];
      }
    }
    return buffer;
  }

  // Triple physically modeled orthogonal M/S stereo acoustic impulse responses:
  // - 'fork': intimate wooden meditation room (1.9s, 12 early taps)
  // - 'bowl': singing bowl resonant chamber (2.6s, 14 early taps)
  // - 'bell': resonant temple sanctuary / pavilion (3.0s, 16 early taps)
  // Uses 2-pole crossover, decorrelated M/S tail (0.78 * mid +/- 0.62 * side),
  // alternating-polarity staggered L/R early reflections, and per-channel Parseval L2 normalization.
  function createAcousticIR(ctx, kind) {
    var isBell = kind === 'bell';
    var isBowl = kind === 'bowl';
    var sr = ctx.sampleRate;
    var duration = isBell ? 2.8 : (isBowl ? 2.3 : 1.7);
    var length = Math.max(1, Math.floor(sr * duration));
    var buffer = ctx.createBuffer(2, length, sr);
    var left = buffer.getChannelData(0);
    var right = buffer.getChannelData(1);

    var baseSeed = isBell ? 0xC71AC91B : (isBowl ? 0xB879C818 : 0xF62AC612);
    var rngM = createSeededRandom(baseSeed);
    var rngS = createSeededRandom((baseSeed ^ 0x51A7E3D9) >>> 0);

    var lowCut = isBell ? 300 : (isBowl ? 320 : 340);
    var highCut = isBell ? 1500 : (isBowl ? 1650 : 1850);
    var aLow = 1 - Math.exp((-2 * Math.PI * lowCut) / sr);
    var aHigh = 1 - Math.exp((-2 * Math.PI * highCut) / sr);

    var onsetTau = isBell ? 0.032 : (isBowl ? 0.028 : 0.020);
    var tauLow = isBell ? 0.48 : (isBowl ? 0.36 : 0.24);
    var tauMid = isBell ? 0.32 : (isBowl ? 0.24 : 0.16);
    var tauHigh = isBell ? 0.15 : (isBowl ? 0.12 : 0.08);
    var wLow = isBell ? 0.46 : (isBowl ? 0.45 : 0.44);
    var wMid = isBell ? 0.36 : (isBowl ? 0.37 : 0.38);
    var wHigh = 0.20;

    var invTauLow = 1 / tauLow;
    var invTauMid = 1 / tauMid;
    var invTauHigh = 1 / tauHigh;
    var invOnset = 1 / onsetTau;
    var invSr = 1 / sr;

    var dOnset = Math.exp(-invSr * invOnset);
    var dLow = Math.exp(-invSr * invTauLow);
    var dMid = Math.exp(-invSr * invTauMid);
    var dHigh = Math.exp(-invSr * invTauHigh);
    var eOnset = 1;
    var eLow = wLow;
    var eMid = wMid;
    var eHigh = wHigh;

    var lp1Ma = 0, lp1Mb = 0, lp2Ma = 0, lp2Mb = 0;
    var lp1Sa = 0, lp1Sb = 0, lp2Sa = 0, lp2Sb = 0;

    for (var i = 0; i < length; i++) {
      var onset = 1 - eOnset;

      var nM = rngM() * 2 - 1;
      lp1Ma += aLow * (nM - lp1Ma); lp1Mb += aLow * (lp1Ma - lp1Mb);
      lp2Ma += aHigh * (nM - lp2Ma); lp2Mb += aHigh * (lp2Ma - lp2Mb);
      var lowM = lp1Mb;
      var midM = lp2Mb - lp1Mb;
      var hiM = nM - lp2Mb;

      var nS = rngS() * 2 - 1;
      lp1Sa += aLow * (nS - lp1Sa); lp1Sb += aLow * (lp1Sa - lp1Sb);
      lp2Sa += aHigh * (nS - lp2Sa); lp2Sb += aHigh * (lp2Sa - lp2Sb);
      var lowS = lp1Sb;
      var midS = lp2Sb - lp1Sb;
      var hiS = nS - lp2Sb;

      var mVal = onset * (lowM * eLow + midM * eMid + hiM * eHigh);
      var sVal = onset * (lowS * (eLow * 0.55) + midS * eMid + hiS * eHigh);
      left[i] = 0.78 * mVal + 0.62 * sVal;
      right[i] = 0.78 * mVal - 0.62 * sVal;

      eOnset *= dOnset;
      eLow *= dLow;
      eMid *= dMid;
      eHigh *= dHigh;
    }

    // Alternating-polarity staggered L/R early reflection taps to break static dual-speaker comb peaks
    var earlyTaps = isBell
      ? [
          { ms: 12.1, gain: 0.24 }, { ms: 16.4, gain: 0.21 }, { ms: 20.8, gain: 0.18 }, { ms: 25.3, gain: 0.17 },
          { ms: 29.7, gain: 0.15 }, { ms: 34.9, gain: 0.14 }, { ms: 39.2, gain: 0.125 }, { ms: 44.6, gain: 0.115 },
          { ms: 49.8, gain: 0.10 }, { ms: 54.4, gain: 0.09 }, { ms: 59.1, gain: 0.08 }, { ms: 63.7, gain: 0.072 },
          { ms: 68.5, gain: 0.062 }, { ms: 73.2, gain: 0.052 }, { ms: 77.6, gain: 0.043 }, { ms: 82.0, gain: 0.035 }
        ]
      : (isBowl
        ? [
            { ms: 10.2, gain: 0.22 }, { ms: 14.1, gain: 0.19 }, { ms: 18.0, gain: 0.165 }, { ms: 22.4, gain: 0.145 },
            { ms: 26.8, gain: 0.13 }, { ms: 31.1, gain: 0.115 }, { ms: 35.6, gain: 0.10 }, { ms: 40.0, gain: 0.09 },
            { ms: 44.3, gain: 0.08 }, { ms: 48.7, gain: 0.07 }, { ms: 52.8, gain: 0.06 }, { ms: 56.4, gain: 0.05 },
            { ms: 59.5, gain: 0.042 }, { ms: 62.0, gain: 0.035 }
          ]
        : [
            { ms: 6.2, gain: 0.20 }, { ms: 9.5, gain: 0.175 }, { ms: 13.1, gain: 0.145 }, { ms: 16.7, gain: 0.125 },
            { ms: 20.2, gain: 0.11 }, { ms: 23.8, gain: 0.095 }, { ms: 27.4, gain: 0.082 }, { ms: 30.9, gain: 0.070 },
            { ms: 34.3, gain: 0.060 }, { ms: 37.8, gain: 0.050 }, { ms: 40.9, gain: 0.042 }, { ms: 44.0, gain: 0.035 }
          ]);

    var tapLpAlpha = 1 - Math.exp((-2 * Math.PI * (isBell ? 3200 : (isBowl ? 3450 : 3800))) / sr);
    var tapLen = Math.min(length, Math.max(8, Math.floor(sr * 0.0022)));
    for (var ti = 0; ti < earlyTaps.length; ti++) {
      var tap = earlyTaps[ti];
      var signL = (ti % 2 === 0) ? 1 : -1;
      var signR = ((ti + 1) % 3 !== 0) ? 1 : -1;
      var staggerMs = 1.4 + (ti % 3) * 0.65;
      var msL = tap.ms;
      var msR = Math.max(0.5, tap.ms + ((ti % 2 === 0) ? staggerMs : -staggerMs * 0.7));
      var targets = [
        { ch: left, ms: msL, sign: signL },
        { ch: right, ms: msR, sign: signR }
      ];
      for (var ci = 0; ci < 2; ci++) {
        var tCfg = targets[ci];
        var baseIdx = Math.floor((tCfg.ms / 1000) * sr);
        if (baseIdx < 0 || baseIdx >= length - 2) {
          continue;
        }
        var g = tap.gain * 0.7071 * tCfg.sign;
        var s = 0;
        for (var k = 0; k < tapLen; k++) {
          var pos = baseIdx + k;
          if (pos >= length) {
            break;
          }
          var imp = k === 0 ? 1 : 0;
          s += tapLpAlpha * (imp * g - s);
          tCfg.ch[pos] += s;
        }
      }
    }

    // Per-channel Parseval sample-rate-invariant L2 normalization and tail taper
    var targetL2 = 0.20 * Math.sqrt(48000 / sr);
    var fadeSamples = Math.min(length, Math.floor(sr * (isBell ? 0.008 : 0.005)));
    var channels = [left, right];
    for (var cIdx = 0; cIdx < 2; cIdx++) {
      var ch = channels[cIdx];
      var sumSq = 0;
      for (var j = 0; j < length; j++) {
        sumSq += ch[j] * ch[j];
      }
      var l2 = Math.sqrt(sumSq);
      var scale = l2 > 1e-9 ? targetL2 / l2 : 1;
      for (var n = 0; n < length; n++) {
        var mult = scale;
        if (n >= length - fadeSamples) {
          mult *= (length - 1 - n) / Math.max(1, fadeSamples);
        }
        ch[n] *= mult;
      }
    }

    return buffer;
  }

  function computeLegacyBeatHz(freq, timbre, beating, bodyShift) {
    if (beating <= 0.01) {
      return 0;
    }
    var expFactor = (Math.exp(2.0 * beating) - 1) / (Math.exp(2.0) - 1);
    var bodyMult = computeBodyBeatMult(bodyShift);
    if (timbre === 'bell') {
      return clamp(0.24 + (freq / 780) * 0.72, 0.26, 1.25) * (0.50 + 1.25 * expFactor) * bodyMult;
    }
    if (timbre === 'bowl') {
      return clamp(0.32 + (freq / 620) * 0.78, 0.34, 1.35) * (0.50 + 1.25 * expFactor) * bodyMult;
    }
    return clamp(0.22 + (freq / 900) * 0.58, 0.24, 0.95) * (0.55 + 1.20 * expFactor) * bodyMult;
  }

  function computeActiveBeatHz(engine, freq, timbre, bodyShift) {
    if (engine._legacyBeatingMode) {
      return computeLegacyBeatHz(freq, timbre, engine.beating, bodyShift);
    }
    return clamp(engine.beatRate, MIN_BEAT_RATE_HZ, MAX_BEAT_RATE_HZ);
  }

  function computeOvertoneBeatHz(baseBeatHz, scale, maxHz) {
    if (baseBeatHz <= BEAT_RATE_EPS || scale <= 0) {
      return 0;
    }
    var raw = baseBeatHz * scale;
    if (!maxHz || maxHz <= 0) {
      return raw;
    }
    var knee = maxHz * 0.72;
    if (raw <= knee) {
      return raw;
    }
    var headroom = maxHz - knee;
    var z = Math.min(12, (raw - knee) / headroom);
    var e2z = Math.exp(2 * z);
    return knee + headroom * ((e2z - 1) / (e2z + 1));
  }

  function computeBeatRatio(depth01, depthWeight, maxRatio) {
    if (depth01 <= BEAT_DEPTH_EPS || depthWeight <= 0) {
      return 0;
    }
    var cap = (typeof maxRatio === 'number' && maxRatio > 0) ? Math.min(maxRatio, 0.92) : 0.92;
    return clamp(Math.pow(clamp(depth01, 0, 1), 1.05) * depthWeight, 0, cap);
  }

  // Constant-power pair normalization: RMS power stays invariant across Depth 0..1
  function computeBeatPairGains(baseAmp, depth01, depthWeight, maxRatio, isBeatActive) {
    if (!isBeatActive || depth01 <= BEAT_DEPTH_EPS || depthWeight <= 0) {
      return { main: baseAmp, twin: 0, ratio: 0 };
    }
    var r = computeBeatRatio(depth01, depthWeight, maxRatio);
    var norm = 1 / Math.sqrt(1 + r * r);
    return { main: baseAmp * norm, twin: baseAmp * r * norm, ratio: r };
  }

  function resolveOvertoneBeatSpec(engine, timbre, modeKey, sizeMix) {
    var table = OVERTONE_BEAT_PROFILES[timbre];
    var base = (table && table[modeKey]) || { scale: 1.0, maxHz: 0, depthWeight: 0.45, maxRatio: 0.50 };
    var scale = (typeof base.scaleMin === 'number')
      ? lerp(base.scaleMin, base.scaleMax, sizeMix)
      : base.scale;
    var maxHz = base.maxHz || 0;
    var depthWeight = base.depthWeight;
    var maxRatio = base.maxRatio;
    var isFundamental = (modeKey === 'f1' || modeKey === 'b20' || modeKey === 'm0');
    var ov = engine.overtoneBeatOverrides && engine.overtoneBeatOverrides[timbre];
    if (ov) {
      if (!isFundamental && typeof ov.rateMult === 'number') {
        scale *= ov.rateMult;
      }
      if (!isFundamental && typeof ov.depthMult === 'number') {
        depthWeight *= ov.depthMult;
      }
      if (ov.modes && ov.modes[modeKey]) {
        var m = ov.modes[modeKey];
        if (typeof m.scale === 'number') {
          scale = m.scale;
        }
        if (typeof m.maxHz === 'number') {
          maxHz = m.maxHz;
        }
        if (typeof m.depthWeight === 'number') {
          depthWeight = m.depthWeight;
        }
        if (typeof m.maxRatio === 'number') {
          maxRatio = m.maxRatio;
        }
      }
    }
    return {
      scale: clamp(scale, 0, 8),
      maxHz: Math.max(0, maxHz),
      depthWeight: clamp(depthWeight, 0, 1.5),
      maxRatio: clamp(maxRatio, 0, 0.92)
    };
  }

  function connectVoiceToBuses(engine, ctx, voiceRoot, timbre, nodesToDisconnect) {
    var voiceDryGain = ctx.createGain();
    voiceDryGain.gain.value = DRY_MIX_BY_TIMBRE[timbre];
    voiceRoot.connect(voiceDryGain);
    voiceDryGain.connect(engine.dryBus);
    nodesToDisconnect.push(voiceDryGain);

    voiceRoot.connect(engine.ensureWetBus(timbre));
  }

  function updateLiveSustain(engine, timeConst, opts) {
    var session = engine.sustainSession;
    if (!session || !engine.ctx || session.stopping) {
      return;
    }
    var options = opts || {};
    var sessionTimbre = session.timbre || engine.timbre;
    if (options.requireTimbre && sessionTimbre !== options.requireTimbre) {
      return;
    }

    var now = engine.ctx.currentTime;
    var nyquistLimit = engine.ctx.sampleRate * 0.45;
    var safeFreq = engine.sustainFreq;
    var bodyShift = engine.getBodySize(sessionTimbre);
    var sizeMix = computeEffectiveSizeMix(safeFreq, bodyShift);
    var beatHz = computeActiveBeatHz(engine, safeFreq, sessionTimbre, bodyShift);
    var beatDepth = engine.beatDepth;
    var beatActive = beatHz > BEAT_RATE_EPS && beatDepth > BEAT_DEPTH_EPS;
    var pressure = engine.strikeForce;
    var skipFreq = Boolean(options.skipFreq);
    var skipAmp = Boolean(options.skipAmp);
    var oscList = session.oscillators;

    if (!options.skipOscillators) {
      for (var i = 0; i < oscList.length; i++) {
        var item = oscList[i];
        if (options.onlyBeatTwins && !item.isBeatTwin) {
          continue;
        }
        if (options.onlyBeatPairs && !item.isBeatMain && !item.isBeatTwin) {
          continue;
        }
        var ratio = item.ratioFn ? item.ratioFn(sizeMix) : item.ratio;
        var beatSpec = item.beatMode
          ? resolveOvertoneBeatSpec(engine, sessionTimbre, item.beatMode, sizeMix)
          : null;
        var modeBeatHz = (item.isBeatTwin && beatSpec)
          ? computeOvertoneBeatHz(beatHz, beatSpec.scale, beatSpec.maxHz)
          : 0;
        var nextFreq = safeFreq * ratio + modeBeatHz;
        var rawBaseAmp = item.ampFn ? item.ampFn(safeFreq, sizeMix, pressure, bodyShift) : item.baseAmp;
        var targetAmp = rawBaseAmp;
        if (beatSpec) {
          var pairGains = computeBeatPairGains(rawBaseAmp, beatDepth, beatSpec.depthWeight, beatSpec.maxRatio, beatActive);
          targetAmp = item.isBeatTwin ? pairGains.twin : pairGains.main;
        }

        if (nextFreq > 20 && nextFreq < nyquistLimit) {
          if (!skipFreq) {
            if (item.seg) {
              item.seg = {
                t: now,
                p: frac(trackedPhaseAt(item, now)),
                from: trackedFreqAt(item, now),
                to: Math.fround(nextFreq),
                tau: timeConst
              };
            }
            item.osc.frequency.setTargetAtTime(nextFreq, now, timeConst);
          }
          if (!skipAmp) {
            item.gain.gain.setTargetAtTime(targetAmp, now, timeConst);
          }
        } else if (!skipAmp && (!skipFreq || options.onlyBeatTwins || options.onlyBeatPairs)) {
          item.gain.gain.setTargetAtTime(0.0, now, timeConst);
        }
      }
    }

    var orbitMult = Math.pow(0.82, bodyShift);
    if (options.updateBowlOrbit && sessionTimbre === 'bowl') {
      var bowlLfoCfg = engine.sustainLfo.bowl;
      if (session.orbitLfos) {
        for (var j = 0; j < session.orbitLfos.length; j++) {
          session.orbitLfos[j].frequency.setTargetAtTime(
            DEFAULT_SUSTAIN_LFO.bowl.bodyRate * orbitMult * bowlLfoCfg.bodyRateMult,
            now,
            0.08
          );
        }
      }
      if (session.overtoneOrbitLfo) {
        session.overtoneOrbitLfo.frequency.setTargetAtTime(
          DEFAULT_SUSTAIN_LFO.bowl.overtoneRate * orbitMult * bowlLfoCfg.overtoneRateMult,
          now,
          0.08
        );
      }
    }

    if (options.updateBodyTone) {
      var eqTc = typeof options.frictionFreqTimeConst === 'number' ? options.frictionFreqTimeConst : timeConst;
      if (session.bodyEQ) {
        var eqQ = sessionTimbre === 'fork'
          ? (4.2 + 1.0 * bodyShift)
          : (sessionTimbre === 'bowl' ? (3.2 + 1.0 * bodyShift) : (2.6 + 0.8 * bodyShift));
        var eqGain = sessionTimbre === 'fork'
          ? (2.2 + 0.8 * bodyShift)
          : (sessionTimbre === 'bowl' ? (3.2 + 1.4 * bodyShift) : (2.4 + 1.4 * bodyShift));
        session.bodyEQ.frequency.setTargetAtTime(clamp(safeFreq, 40, nyquistLimit * 0.85), now, eqTc);
        session.bodyEQ.Q.setTargetAtTime(eqQ, now, eqTc);
        session.bodyEQ.gain.setTargetAtTime(eqGain, now, eqTc);
      }
      if (session.harshDip) {
        session.harshDip.frequency.setTargetAtTime(
          clamp(Math.max(safeFreq * 3.8, 2300), 2300, 3200),
          now,
          eqTc
        );
      }
      if (session.warmLP) {
        var lpFreq = sessionTimbre === 'fork'
          ? clamp(safeFreq * 4.5 + 1200, 2200, Math.min(6800, nyquistLimit))
          : (sessionTimbre === 'bowl'
            ? clamp((safeFreq * 3.8 + 850) * Math.pow(0.86, bodyShift), 1450, Math.min(4200, nyquistLimit))
            : clamp((safeFreq * 5.2 + 1200) * Math.pow(0.86, bodyShift), 2200, Math.min(5600, nyquistLimit)));
        session.warmLP.frequency.setTargetAtTime(lpFreq, now, eqTc);
      }
    }

    if (options.updateBowlFrictionFreq) {
      var fTc = typeof options.frictionFreqTimeConst === 'number' ? options.frictionFreqTimeConst : 0.08;
      var f0ResFreq = clamp(safeFreq, 40, nyquistLimit * 0.85);
      var f0ResQ = 20 + 6 * bodyShift;
      var m30ResFreq = clamp(safeFreq * lerp(2.98, 2.88, sizeMix), 80, Math.min(2600, nyquistLimit * 0.85));
      var m30ResQ = 18 + 5 * bodyShift;
      if (session.frictionContactLP) {
        session.frictionContactLP.frequency.setTargetAtTime(
          clamp(safeFreq * 1.8 + 380, 580, 1150),
          now,
          fTc
        );
      }
      if (session.frictionContactBP) {
        session.frictionContactBP.frequency.setTargetAtTime(
          clamp(safeFreq * 1.15 + 140, 220, 760),
          now,
          fTc
        );
      }
      if (session.bowlResF0a) {
        session.bowlResF0a.frequency.setTargetAtTime(f0ResFreq, now, fTc);
        session.bowlResF0a.Q.setTargetAtTime(f0ResQ, now, fTc);
      }
      if (session.bowlResF0b) {
        session.bowlResF0b.frequency.setTargetAtTime(f0ResFreq, now, fTc);
        session.bowlResF0b.Q.setTargetAtTime(f0ResQ, now, fTc);
      }
      if (session.bowlResM30a) {
        session.bowlResM30a.frequency.setTargetAtTime(m30ResFreq, now, fTc);
        session.bowlResM30a.Q.setTargetAtTime(m30ResQ, now, fTc);
      }
      if (session.bowlResM30b) {
        session.bowlResM30b.frequency.setTargetAtTime(m30ResFreq, now, fTc);
        session.bowlResM30b.Q.setTargetAtTime(m30ResQ, now, fTc);
      }
      if (session.bowlResM30Gain) {
        session.bowlResM30Gain.gain.setTargetAtTime(
          0.95 * sustainWarmthRolloff(m30ResFreq),
          now,
          fTc
        );
      }
    }

    if (options.updateBowlFrictionLevel && session.frictionLevelGain) {
      session.frictionLevelGain.gain.setTargetAtTime(
        0.55 + 0.65 * Math.pow(pressure, 1.35),
        now,
        0.08
      );
    }

    if (options.updateSustainLfoDepth && sessionTimbre === 'bowl') {
      var bowlDepthCfg = engine.sustainLfo.bowl;
      if (session.orbitDepthGain) {
        session.orbitDepthGain.gain.setTargetAtTime(bowlDepthCfg.bodyDepth, now, 0.08);
      }
      if (session.overtoneOrbitDepthGain) {
        session.overtoneOrbitDepthGain.gain.setTargetAtTime(bowlDepthCfg.overtoneDepth, now, 0.08);
      }
    }
  }

  function MeditationAudioEngine() {
    this.ctx = null;
    this.dryBus = null;
    this.dryPathGain = null;
    this.chorusNodes = null;
    this.stereoMode = 'chorus';
    this.wetBuses = {
      fork: null,
      bowl: null,
      bell: null
    };
    this.masterBus = null;
    this.masterGain = null;
    this.safetyLimiter = null;
    this.analyser = null;
    this.analyserByteData = null;
    this.analyserSample = { hasAudio: false, energy: 0 };
    this.noiseBuffer = null;
    this.frictionBuffer = null;

    this.timbre = 'fork';
    this.volume = 0.65;
    this.decaySeconds = 12;
    this.strikeForce = 0.68;
    this.beatRate = DEFAULT_BEAT_BY_TIMBRE.fork.rate;
    this.beatDepth = DEFAULT_BEAT_BY_TIMBRE.fork.depth;
    this.beating = this.beatDepth;
    this._legacyBeatingMode = false;
    this.overtoneBeatMode = 'auto';
    this.overtoneBeatOverrides = { fork: null, bowl: null, bell: null };
    this.sustainLfo = {
      bowl: {
        bodyRateMult: DEFAULT_SUSTAIN_LFO.bowl.bodyRateMult,
        bodyDepth: DEFAULT_SUSTAIN_LFO.bowl.bodyDepth,
        overtoneRateMult: DEFAULT_SUSTAIN_LFO.bowl.overtoneRateMult,
        overtoneDepth: DEFAULT_SUSTAIN_LFO.bowl.overtoneDepth
      }
    };
    this.bodyShifts = { fork: 0, bowl: 0, bell: 0 };

    this.activeVoices = new Set();
    this.fadingVoices = new Set();
    this.fadingSustains = new Set();
    this.sustainSession = null;
    this.sustainPending = false;
    this.sustainFreq = 432;
    this.sustainRequestId = 0;
    this.keepAliveNodes = null;
    this.keepAliveWanted = false;
    this.keepAliveRequestId = 0;
  }

  MeditationAudioEngine.prototype.ensureContext = function () {
    var AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (!AudioCtx) {
      return Promise.reject(new Error('Web Audio API is not supported in this browser.'));
    }

    configureMobileAudioSession();

    if (this.ctx && this.ctx.state === 'closed') {
      this.ctx = null;
      this.dryBus = null;
      this.dryPathGain = null;
      this.chorusNodes = null;
      this.masterBus = null;
      this.masterGain = null;
      this.safetyLimiter = null;
      this.analyser = null;
      this.wetBuses = { fork: null, bowl: null, bell: null };
      this.noiseBuffer = null;
      this.frictionBuffer = null;
      this.keepAliveNodes = null;
      this.activeVoices.clear();
      this.fadingVoices.clear();
      this.fadingSustains.clear();
      this.sustainSession = null;
      this.sustainPending = false;
    }

    if (!this.ctx) {
      var ctx;
      try {
        ctx = new AudioCtx({ latencyHint: 'playback' });
      } catch (e) {
        ctx = new AudioCtx();
      }
      this.ctx = ctx;

      this.dryBus = pinStereoNode(ctx.createGain());
      this.dryBus.gain.value = 1.0;

      this.dryPathGain = pinStereoNode(ctx.createGain());

      this.masterBus = pinStereoNode(ctx.createGain());
      this.masterBus.gain.value = 1.0;

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.volume * 0.85;

      this.safetyLimiter = ctx.createWaveShaper();
      this.safetyLimiter.curve = createSafetyLimiterCurve();
      this.safetyLimiter.oversample = '2x';

      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.72;

      var chorusInput = ctx.createGain();
      chorusInput.channelCount = 1;
      chorusInput.channelCountMode = 'explicit';
      chorusInput.channelInterpretation = 'speakers';

      var chorusHPF = ctx.createBiquadFilter();
      chorusHPF.type = 'highpass';
      chorusHPF.frequency.value = STEREO_CHORUS_CONFIG.hpfHz;
      chorusHPF.Q.value = 0.707;

      var chorusLPF = ctx.createBiquadFilter();
      chorusLPF.type = 'lowpass';
      chorusLPF.frequency.value = STEREO_CHORUS_CONFIG.lpfHz;
      chorusLPF.Q.value = 0.65;

      var chorusDelay = ctx.createDelay(STEREO_CHORUS_CONFIG.maxDelaySec);
      chorusDelay.delayTime.setValueAtTime(STEREO_CHORUS_CONFIG.delaySec, ctx.currentTime);

      var chorusLfo = ctx.createOscillator();
      chorusLfo.type = 'sine';
      chorusLfo.frequency.setValueAtTime(STEREO_CHORUS_CONFIG.lfoRateHz, ctx.currentTime);

      var chorusLfoDepth = ctx.createGain();
      chorusLfoDepth.gain.setValueAtTime(STEREO_CHORUS_CONFIG.depthSec, ctx.currentTime);

      var chorusSideL = ctx.createGain();
      var chorusSideR = ctx.createGain();
      var chorusMerger = ctx.createChannelMerger(2);

      this.dryBus.connect(this.dryPathGain);
      this.dryPathGain.connect(this.masterBus);

      this.dryBus.connect(chorusInput);
      chorusInput.connect(chorusHPF);
      chorusHPF.connect(chorusLPF);
      chorusLPF.connect(chorusDelay);
      chorusLfo.connect(chorusLfoDepth);
      chorusLfoDepth.connect(chorusDelay.delayTime);
      chorusLfo.start(ctx.currentTime);

      chorusDelay.connect(chorusSideL);
      chorusDelay.connect(chorusSideR);
      chorusSideL.connect(chorusMerger, 0, 0);
      chorusSideR.connect(chorusMerger, 0, 1);
      chorusMerger.connect(this.masterBus);

      this.chorusNodes = {
        input: chorusInput,
        hpf: chorusHPF,
        lpf: chorusLPF,
        delay: chorusDelay,
        lfo: chorusLfo,
        lfoDepth: chorusLfoDepth,
        sideL: chorusSideL,
        sideR: chorusSideR,
        merger: chorusMerger
      };
      this.applyStereoMode(true);

      this.masterBus.connect(this.masterGain);
      this.masterGain.connect(this.safetyLimiter);
      this.safetyLimiter.connect(this.analyser);
      this.analyser.connect(ctx.destination);
    }

    if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
      return this.ctx.resume().then(function () {
        return this.ctx;
      }.bind(this));
    }

    return Promise.resolve(this.ctx);
  };

  MeditationAudioEngine.prototype.applyStereoMode = function (immediate) {
    if (!this.ctx || !this.dryPathGain || !this.chorusNodes || !this.masterBus) {
      return;
    }
    var mode = this.stereoMode;
    var targetDry = mode === 'chorus' ? STEREO_CHORUS_CONFIG.dryGain : 1.0;
    var targetSide = mode === 'chorus' ? STEREO_CHORUS_CONFIG.wetGain : 0.0;
    var targetChannels = mode === 'mono' ? 1 : 2;
    if (this.masterBus.channelCount !== targetChannels) {
      this.masterBus.channelCount = targetChannels;
    }
    if (immediate) {
      this.dryPathGain.gain.value = targetDry;
      this.chorusNodes.sideL.gain.value = targetSide;
      this.chorusNodes.sideR.gain.value = -targetSide;
    } else {
      var now = this.ctx.currentTime;
      this.dryPathGain.gain.setTargetAtTime(targetDry, now, 0.03);
      this.chorusNodes.sideL.gain.setTargetAtTime(targetSide, now, 0.03);
      this.chorusNodes.sideR.gain.setTargetAtTime(-targetSide, now, 0.03);
    }
  };

  MeditationAudioEngine.prototype.setStereoMode = function (mode) {
    if (mode !== 'chorus' && mode !== 'dry-stereo' && mode !== 'mono') {
      return;
    }
    this.stereoMode = mode;
    this.applyStereoMode(false);
  };

  MeditationAudioEngine.prototype.getStereoMode = function () {
    return this.stereoMode;
  };

  MeditationAudioEngine.prototype.ensureWetBus = function (timbre) {
    var key = (timbre === 'bell' || timbre === 'bowl') ? timbre : 'fork';
    var cached = this.wetBuses[key];
    if (cached) {
      return cached.send;
    }
    var ctx = this.ctx;
    var cfg = WET_BUS_CONFIG[key];

    var send = pinStereoNode(ctx.createGain());
    send.gain.value = cfg.send;

    var preDelay = ctx.createDelay(0.1);
    preDelay.delayTime.value = cfg.preDelay;

    var hpf = ctx.createBiquadFilter();
    hpf.type = 'highpass';
    hpf.frequency.value = cfg.hpf;
    hpf.Q.value = 0.55;

    var convolver = ctx.createConvolver();
    convolver.normalize = false;
    convolver.buffer = createAcousticIR(ctx, key);

    var filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cfg.cutoff;
    filter.Q.value = 0.65;

    send.connect(preDelay);
    preDelay.connect(hpf);
    hpf.connect(convolver);
    convolver.connect(filter);
    filter.connect(this.masterBus);

    this.wetBuses[key] = {
      send: send,
      preDelay: preDelay,
      hpf: hpf,
      convolver: convolver,
      filter: filter
    };
    return send;
  };

  MeditationAudioEngine.prototype.ensureNoiseBuffer = function () {
    if (!this.noiseBuffer && this.ctx) {
      this.noiseBuffer = createNoiseBuffer(this.ctx, 0.14);
    }
    return this.noiseBuffer;
  };

  MeditationAudioEngine.prototype.ensureFrictionBuffer = function () {
    if (!this.frictionBuffer && this.ctx) {
      this.frictionBuffer = createLoopingFrictionBuffer(this.ctx, 4.0);
    }
    return this.frictionBuffer;
  };

  MeditationAudioEngine.prototype.resumeIfNeeded = function () {
    if (this.ctx && (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted')) {
      configureMobileAudioSession();
      return this.ctx.resume().catch(function () {
        // Ignore resume rejection outside user gesture
      });
    }
    return Promise.resolve();
  };

  MeditationAudioEngine.prototype.setKeepAlive = function (enabled) {
    var shouldEnable = Boolean(enabled);
    this.keepAliveWanted = shouldEnable;
    var reqId = ++this.keepAliveRequestId;
    var self = this;

    if (!shouldEnable) {
      var nodes = this.keepAliveNodes;
      this.keepAliveNodes = null;
      if (!nodes || !this.ctx || this.ctx.state === 'closed') {
        return Promise.resolve();
      }
      var stopNow = this.ctx.currentTime;
      try {
        nodes.gain.gain.cancelScheduledValues(stopNow);
        nodes.gain.gain.setValueAtTime(clamp(nodes.gain.gain.value, 0, 0.001), stopNow);
        nodes.gain.gain.linearRampToValueAtTime(0.0, stopNow + 0.06);
      } catch (e) {
        // Ignore scheduling errors
      }
      setTimeout(function () {
        try {
          nodes.osc.stop();
        } catch (err) {
          // Already stopped
        }
        try {
          nodes.osc.disconnect();
        } catch (err) {
          // Already disconnected
        }
        try {
          nodes.gain.disconnect();
        } catch (err) {
          // Already disconnected
        }
      }, 100);
      return Promise.resolve();
    }

    if (this.keepAliveNodes) {
      return Promise.resolve();
    }

    return this.ensureContext().then(function (ctx) {
      if (!self.keepAliveWanted || reqId !== self.keepAliveRequestId || self.keepAliveNodes) {
        return;
      }
      var now = ctx.currentTime;
      var osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(20, now);

      var gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0, now);
      gain.gain.linearRampToValueAtTime(0.000035, now + 0.06);

      // Bypass masterGain, compressor, and analyser so mute and waveform visuals stay unaffected
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);

      self.keepAliveNodes = {
        osc: osc,
        gain: gain
      };
    }).catch(function () {
      // Ignore keep-alive failures outside gesture
    });
  };

  MeditationAudioEngine.prototype.hasActiveAudio = function () {
    return Boolean(this.sustainSession) || this.sustainPending || this.fadingSustains.size > 0 || this.activeVoices.size > 0 || this.fadingVoices.size > 0;
  };

  MeditationAudioEngine.prototype.syncPolyphonyHeadroom = function () {
    if (!this.ctx || !this.masterBus || this.ctx.state === 'closed') {
      return;
    }
    var activeCount = this.activeVoices.size + (this.sustainSession ? 1 : 0);
    var target = activeCount <= 1 ? 1.0 : 1 / Math.sqrt(1 + 0.32 * (activeCount - 1));
    var tc = activeCount <= 1 ? 0.28 : 0.015;
    this.masterBus.gain.setTargetAtTime(target, this.ctx.currentTime, tc);
  };

  MeditationAudioEngine.prototype.setVolume = function (value) {
    var num = Number(value);
    this.volume = clamp(Number.isFinite(num) ? num : 0.65, 0, 1);
    if (this.ctx && this.masterGain) {
      var now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(this.volume * 0.85, now, 0.025);
    }
  };

  MeditationAudioEngine.prototype.setDecay = function (seconds) {
    var num = Number(seconds);
    this.decaySeconds = Math.round(clamp(Number.isFinite(num) ? num : 12, 3, 45));
  };

  MeditationAudioEngine.prototype.getBodySize = function (timbre) {
    var key = timbre || this.timbre;
    if (key !== 'fork' && key !== 'bowl' && key !== 'bell') {
      return 0;
    }
    return this.bodyShifts[key] || 0;
  };

  MeditationAudioEngine.prototype.setBodySize = function (timbre, shiftValue) {
    var key = (timbre === 'fork' || timbre === 'bowl' || timbre === 'bell') ? timbre : this.timbre;
    var num = Number(shiftValue);
    this.bodyShifts[key] = clamp(Number.isFinite(num) ? num : 0, -1, 1);

    updateLiveSustain(this, 0.06, {
      requireTimbre: key,
      updateBodyTone: true,
      updateBowlOrbit: key === 'bowl',
      updateBowlFrictionFreq: key === 'bowl',
      frictionFreqTimeConst: 0.08
    });
  };

  MeditationAudioEngine.prototype.setStrikeForce = function (value) {
    var num = Number(value);
    this.strikeForce = clamp(Number.isFinite(num) ? num : 0.72, 0.2, 1.0);

    // Live rubbing pressure & overtone bloom control for active singing bowl sustain
    updateLiveSustain(this, 0.08, {
      requireTimbre: 'bowl',
      skipFreq: true,
      updateBowlFrictionLevel: true
    });
  };

  MeditationAudioEngine.prototype.setBeatRate = function (hz) {
    var num = Number(hz);
    var prevActive = this.beatRate > BEAT_RATE_EPS && this.beatDepth > BEAT_DEPTH_EPS;
    this._legacyBeatingMode = false;
    var fallback = (DEFAULT_BEAT_BY_TIMBRE[this.timbre] || DEFAULT_BEAT_BY_TIMBRE.fork).rate;
    this.beatRate = clamp(Number.isFinite(num) ? num : fallback, MIN_BEAT_RATE_HZ, MAX_BEAT_RATE_HZ);
    var nextActive = this.beatRate > BEAT_RATE_EPS && this.beatDepth > BEAT_DEPTH_EPS;

    if (prevActive === nextActive) {
      updateLiveSustain(this, 0.05, {
        onlyBeatTwins: true,
        skipAmp: true
      });
    } else {
      updateLiveSustain(this, 0.05, {
        onlyBeatPairs: true
      });
    }
  };

  MeditationAudioEngine.prototype.setBeatDepth = function (depth01) {
    var num = Number(depth01);
    this._legacyBeatingMode = false;
    var fallback = (DEFAULT_BEAT_BY_TIMBRE[this.timbre] || DEFAULT_BEAT_BY_TIMBRE.fork).depth;
    this.beatDepth = clamp(Number.isFinite(num) ? num : fallback, 0.0, 1.0);
    this.beating = this.beatDepth;

    updateLiveSustain(this, 0.05, {
      onlyBeatPairs: true,
      skipFreq: true
    });
  };

  MeditationAudioEngine.prototype.getBeatRate = function () {
    return this.beatRate;
  };

  MeditationAudioEngine.prototype.getBeatDepth = function () {
    return this.beatDepth;
  };

  MeditationAudioEngine.prototype.getBeatState = function () {
    if (this.beatDepth <= BEAT_DEPTH_EPS) {
      return 'disabled';
    }
    if (!this._legacyBeatingMode && this.beatRate <= BEAT_RATE_EPS) {
      return 'zero-rate';
    }
    return 'active';
  };

  // Legacy coupled beating setter preserved for backward compatibility
  MeditationAudioEngine.prototype.setBeating = function (value) {
    var num = Number(value);
    var v = clamp(Number.isFinite(num) ? num : 0.60, 0.0, 1.0);
    this._legacyBeatingMode = true;
    this.beating = v;
    this.beatDepth = v;
    this.beatRate = computeLegacyBeatHz(this.sustainFreq || 432, this.timbre, v, this.getBodySize(this.timbre));

    updateLiveSustain(this, 0.05, {
      onlyBeatPairs: true
    });
  };

  MeditationAudioEngine.prototype.getOvertoneBeatProfile = function (timbre) {
    var key = (timbre === 'fork' || timbre === 'bowl' || timbre === 'bell') ? timbre : this.timbre;
    var base = OVERTONE_BEAT_PROFILES[key];
    var out = {};
    for (var modeKey in base) {
      if (Object.prototype.hasOwnProperty.call(base, modeKey)) {
        var spec = resolveOvertoneBeatSpec(this, key, modeKey, 0.5);
        out[modeKey] = {
          scale: spec.scale,
          maxHz: spec.maxHz,
          depthWeight: spec.depthWeight,
          maxRatio: spec.maxRatio
        };
      }
    }
    return out;
  };

  MeditationAudioEngine.prototype.setOvertoneBeatConfig = function (timbre, config) {
    var key = (timbre === 'fork' || timbre === 'bowl' || timbre === 'bell') ? timbre : this.timbre;
    if (!config) {
      this.overtoneBeatOverrides[key] = null;
    } else {
      var clean = {};
      if (typeof config.rateMult === 'number' && Number.isFinite(config.rateMult)) {
        clean.rateMult = clamp(config.rateMult, 0.1, 4.0);
      }
      if (typeof config.depthMult === 'number' && Number.isFinite(config.depthMult)) {
        clean.depthMult = clamp(config.depthMult, 0.0, 2.0);
      }
      if (config.modes && typeof config.modes === 'object') {
        clean.modes = {};
        for (var modeKey in config.modes) {
          if (Object.prototype.hasOwnProperty.call(config.modes, modeKey) && config.modes[modeKey]) {
            var src = config.modes[modeKey];
            var dst = {};
            if (typeof src.scale === 'number' && Number.isFinite(src.scale)) {
              dst.scale = clamp(src.scale, 0, 8);
            }
            if (typeof src.maxHz === 'number' && Number.isFinite(src.maxHz)) {
              dst.maxHz = clamp(src.maxHz, 0, 20);
            }
            if (typeof src.depthWeight === 'number' && Number.isFinite(src.depthWeight)) {
              dst.depthWeight = clamp(src.depthWeight, 0, 1.5);
            }
            if (typeof src.maxRatio === 'number' && Number.isFinite(src.maxRatio)) {
              dst.maxRatio = clamp(src.maxRatio, 0, 0.92);
            }
            clean.modes[modeKey] = dst;
          }
        }
      }
      this.overtoneBeatOverrides[key] = clean;
    }
    var hasAny = Boolean(this.overtoneBeatOverrides.fork || this.overtoneBeatOverrides.bowl || this.overtoneBeatOverrides.bell);
    this.overtoneBeatMode = hasAny ? 'custom' : 'auto';

    updateLiveSustain(this, 0.05, {
      requireTimbre: key,
      onlyBeatPairs: true
    });
  };

  MeditationAudioEngine.prototype.getSustainLfo = function (timbre) {
    var key = (timbre === 'fork' || timbre === 'bowl' || timbre === 'bell') ? timbre : this.timbre;
    if (key !== 'bowl') {
      return null;
    }
    var b = this.sustainLfo.bowl;
    return {
      bodyRateMult: b.bodyRateMult,
      bodyDepth: b.bodyDepth,
      overtoneRateMult: b.overtoneRateMult,
      overtoneDepth: b.overtoneDepth
    };
  };

  MeditationAudioEngine.prototype.setSustainLfo = function (timbre, cfg) {
    var key = (timbre === 'fork' || timbre === 'bowl' || timbre === 'bell') ? timbre : this.timbre;
    if (key !== 'bowl' || !cfg || typeof cfg !== 'object') {
      return;
    }
    var b = this.sustainLfo.bowl;
    if (typeof cfg.bodyRateMult === 'number' && Number.isFinite(cfg.bodyRateMult)) {
      b.bodyRateMult = clamp(cfg.bodyRateMult, 0.2, 3.0);
    }
    if (typeof cfg.bodyDepth === 'number' && Number.isFinite(cfg.bodyDepth)) {
      b.bodyDepth = clamp(cfg.bodyDepth, 0.0, 0.15);
    }
    if (typeof cfg.overtoneRateMult === 'number' && Number.isFinite(cfg.overtoneRateMult)) {
      b.overtoneRateMult = clamp(cfg.overtoneRateMult, 0.2, 3.0);
    }
    if (typeof cfg.overtoneDepth === 'number' && Number.isFinite(cfg.overtoneDepth)) {
      b.overtoneDepth = clamp(cfg.overtoneDepth, 0.0, 0.30);
    }
    updateLiveSustain(this, 0.08, {
      requireTimbre: 'bowl',
      skipOscillators: true,
      updateBowlOrbit: true,
      updateSustainLfoDepth: true
    });
  };

  MeditationAudioEngine.prototype.setTimbre = function (timbre) {
    if (timbre !== 'fork' && timbre !== 'bowl' && timbre !== 'bell') {
      return;
    }
    if (this.timbre === timbre) {
      return;
    }
    var wasSustaining = Boolean(this.sustainSession) || this.sustainPending;
    this.timbre = timbre;

    if (wasSustaining) {
      var freq = this.sustainFreq;
      this.stopSustain(0.65);
      this.startSustain(freq).catch(function () {});
    }
  };

  MeditationAudioEngine.prototype.isSustaining = function () {
    return Boolean(this.sustainSession) || this.sustainPending;
  };

  MeditationAudioEngine.prototype.getPhaseReference = function (freq, t, fallbackFreq) {
    var f = Math.fround(freq);
    var fb = typeof fallbackFreq === 'number' ? Math.fround(fallbackFreq) : f;
    if (!this.sustainSession && (!this.fadingSustains || this.fadingSustains.size === 0)) {
      return fb * t;
    }
    var sessions = [];
    if (this.sustainSession) {
      sessions.push(this.sustainSession);
    }
    if (this.fadingSustains && this.fadingSustains.size > 0) {
      var fading = Array.from(this.fadingSustains);
      for (var fi = fading.length - 1; fi >= 0; fi--) {
        sessions.push(fading[fi]);
      }
    }
    for (var si = 0; si < sessions.length; si++) {
      var sess = sessions[si];
      if (!sess || !sess.oscillators) {
        continue;
      }
      var list = sess.oscillators;
      for (var oi = 0; oi < list.length; oi++) {
        var item = list[oi];
        if (item && item.seg && Math.abs(item.seg.to - f) < 0.02) {
          return trackedPhaseAt(item, t);
        }
      }
    }
    if (fb !== f) {
      for (var si2 = 0; si2 < sessions.length; si2++) {
        var sess2 = sessions[si2];
        if (!sess2 || !sess2.oscillators) {
          continue;
        }
        var list2 = sess2.oscillators;
        for (var oi2 = 0; oi2 < list2.length; oi2++) {
          var item2 = list2[oi2];
          if (item2 && item2.seg && Math.abs(item2.seg.to - fb) < 0.02) {
            return trackedPhaseAt(item2, t);
          }
        }
      }
    }
    return fb * t;
  };

  MeditationAudioEngine.prototype.strike = function (freq, overrideForce) {
    var safeFreq = clamp(Number(freq) || 432, 20, 20000);
    var rawForce = Number(overrideForce);
    var requestedForce = Number.isFinite(rawForce) ? clamp(rawForce, 0.2, 1.0) : this.strikeForce;
    var activeTimbre = this.timbre;
    var self = this;

    return this.ensureContext().then(function (ctx) {
      self.ensureWetBus(activeTimbre);
      self.ensureNoiseBuffer();
      var now = ctx.currentTime;
      var baseLat = (typeof ctx.baseLatency === 'number' && Number.isFinite(ctx.baseLatency)) ? ctx.baseLatency : 0;
      var strikeLookahead = clamp(Math.max(STRIKE_LOOKAHEAD, baseLat + 0.028), STRIKE_LOOKAHEAD, 0.090);
      var baseTime = now + strikeLookahead;
      var nyquistLimit = ctx.sampleRate * 0.45;
      var decay = self.decaySeconds;

      var voiceRoot = pinStereoNode(ctx.createGain());
      voiceRoot.gain.setValueAtTime(1.0, now);

      var nodesToStop = [];
      var nodesToDisconnect = [voiceRoot];
      var maxDuration = 0.5;
      var actualForce = requestedForce;
      var actualBeatHz = 0;
      var pendingLobeLfo = null;

      connectVoiceToBuses(self, ctx, voiceRoot, activeTimbre, nodesToDisconnect);

      // Exact physical exponential partial scheduler using true time constant tauSec
      function schedulePartial(targetNode, opts) {
        var partialFreq = opts.freq;
        var peakAmp = opts.peak;
        var tauSec = opts.tau;
        if (
          !Number.isFinite(partialFreq) ||
          partialFreq <= 20 ||
          partialFreq >= nyquistLimit ||
          !Number.isFinite(peakAmp) ||
          peakAmp < 0.0001 ||
          !Number.isFinite(tauSec) ||
          tauSec <= 0.005
        ) {
          return null;
        }
        var delay = opts.delay || 0;
        var startAt = baseTime + delay;
        var attackSec = Math.max(0.0018, opts.attack);
        var t60 = Math.max(0.02, tauSec * LN_1000);
        var rawEndAmp = Math.max(0.00001, peakAmp * 0.0004);
        var t60Amp = Math.max(rawEndAmp * 2, peakAmp * 0.001);
        var endAmp = Math.min(t60Amp * 0.5, rawEndAmp);
        var useTwoStage = Boolean(opts.twoStage) && t60 > 2.5;
        var rampSec;

        var osc = ctx.createOscillator();
        osc.type = 'sine';
        var refFreq = opts.phaseRefFreq || partialFreq;
        var hasGlide = Boolean(opts.startFreq && opts.glideSec && opts.startFreq > 20 && opts.startFreq < nyquistLimit);
        var preFreq;
        var targetCycles;
        if (hasGlide) {
          var f1 = Math.fround(opts.startFreq);
          var f0 = Math.fround(partialFreq);
          var gSec = opts.glideSec;
          var glideCycles = Math.abs(f0 - f1) < 1e-6 ? f1 * gSec : (gSec * (f0 - f1)) / Math.log(f0 / f1);
          targetCycles = self.getPhaseReference(Math.fround(refFreq), startAt + gSec) - glideCycles;
          preFreq = f1;
          osc.frequency.setValueAtTime(opts.startFreq, now);
          osc.frequency.setValueAtTime(opts.startFreq, startAt);
          osc.frequency.exponentialRampToValueAtTime(partialFreq, startAt + gSec);
        } else {
          targetCycles = self.getPhaseReference(Math.fround(partialFreq), startAt, Math.fround(refFreq));
          preFreq = Math.fround(partialFreq);
          osc.frequency.setValueAtTime(partialFreq, now);
        }
        var minMargin = Math.min(Math.max(0.024, baseLat + 0.010), Math.max(0.004, startAt - now - 1 / Math.max(20, preFreq) - 0.001));
        var oscStart = Math.min(startAt, phaseLockedStart(startAt, preFreq, targetCycles, now + minMargin));

        var env = ctx.createGain();
        env.gain.setValueAtTime(0.0, now);
        env.gain.setValueAtTime(0.0, startAt);
        env.gain.linearRampToValueAtTime(peakAmp, startAt + attackSec);
        if (useTwoStage) {
          var stageK = opts.twoStageK || TWO_STAGE_DECAY_K[activeTimbre] || 1.35;
          var settleSec = t60 * TWO_STAGE_SETTLE_FRAC;
          var tau2 = (t60 * (1 + (stageK - 1) * TWO_STAGE_SETTLE_FRAC)) / LN_1000;
          var tau1 = tau2 / stageK;
          var settleAmp = Math.max(t60Amp * 1.5, peakAmp * Math.exp(-settleSec / tau1));
          var tailExtra = Math.min(0.95, tau2 * Math.log(t60Amp / endAmp));
          rampSec = t60 + tailExtra;
          env.gain.exponentialRampToValueAtTime(settleAmp, startAt + attackSec + settleSec);
          env.gain.exponentialRampToValueAtTime(t60Amp, startAt + attackSec + t60);
          env.gain.exponentialRampToValueAtTime(endAmp, startAt + attackSec + rampSec);
        } else {
          var tailExtraSingle = Math.min(0.85, tauSec * Math.log(t60Amp / endAmp));
          rampSec = t60 + tailExtraSingle;
          env.gain.exponentialRampToValueAtTime(t60Amp, startAt + attackSec + t60);
          env.gain.exponentialRampToValueAtTime(endAmp, startAt + attackSec + rampSec);
        }
        env.gain.linearRampToValueAtTime(0.0, startAt + attackSec + rampSec + 0.12);

        if (typeof opts.pan === 'number' && opts.pan !== 0) {
          var panner = createStereoPanner(ctx, opts.pan);
          env.connect(panner);
          panner.connect(targetNode);
          nodesToDisconnect.push(panner);
        } else {
          env.connect(targetNode);
        }

        osc.connect(env);

        var stopTime = Math.max(oscStart + 0.01, startAt + attackSec + rampSec + 0.16);
        osc.start(oscStart);
        osc.stop(stopTime);

        nodesToStop.push(osc);
        nodesToDisconnect.push(osc, env);
        var totalSpan = delay + attackSec + rampSec + 0.16;
        if (totalSpan > maxDuration) {
          maxDuration = totalSpan;
        }
        return osc;
      }

      function scheduleBeatPair(targetNode, beatMode, mainOpts, twinOpts, pairSizeMix, pairBeatHz, pairDepth, pairActive) {
        var spec = resolveOvertoneBeatSpec(self, activeTimbre, beatMode, pairSizeMix);
        var gains = computeBeatPairGains(mainOpts.peak, pairDepth, spec.depthWeight, spec.maxRatio, pairActive);
        mainOpts.peak = gains.main;
        schedulePartial(targetNode, mainOpts);
        if (pairActive && gains.twin >= 0.0001) {
          var modeBeatHz = computeOvertoneBeatHz(pairBeatHz, spec.scale, spec.maxHz);
          if (modeBeatHz > BEAT_RATE_EPS) {
            twinOpts.freq = mainOpts.freq + modeBeatHz;
            twinOpts.phaseRefFreq = mainOpts.freq;
            twinOpts.peak = gains.twin;
            twinOpts.pan = mainOpts.pan || 0;
            schedulePartial(targetNode, twinOpts);
          }
        }
      }

      if (activeTimbre === 'bell') {
        var bellBodyShift = self.getBodySize('bell');
        var bellTauMult = computeBodyTauMult(bellBodyShift);
        var bellLowerMult = Math.pow(1.35, bellBodyShift);
        var bellUpperMult = Math.pow(0.76, bellBodyShift);
        actualForce = clamp(requestedForce * (0.95 + Math.random() * 0.10), 0.18, 1.0);
        var velAmp = 0.26 + 0.74 * Math.pow(actualForce, 1.28);
        var sizeMix = computeEffectiveSizeMix(safeFreq, bellBodyShift);
        var bellT60 = decay * computeFreqDecayMult(safeFreq, 'bell') * bellTauMult;
        var bellTau0 = bellT60 / LN_1000;
        var bellOtTau0 = bellTau0 * 0.85;
        actualBeatHz = computeActiveBeatHz(self, safeFreq, 'bell', bellBodyShift);
        if (self._legacyBeatingMode) {
          actualBeatHz *= (0.94 + Math.random() * 0.12);
        }
        var bellBeatDepth = self.beatDepth;
        var hasBeating = actualBeatHz > BEAT_RATE_EPS && bellBeatDepth > BEAT_DEPTH_EPS;
        var strikeAngle = Math.random() * Math.PI * 2;
        function modalExcite(mOrder, phaseOff) {
          return 0.72 + 0.44 * Math.abs(Math.cos(mOrder * strikeAngle + phaseOff));
        }
        function jitterRatio(baseRatio, pct) {
          return baseRatio * (1 + (Math.random() * 2 - 1) * pct);
        }

        // Clean linear tone conditioning stage with gentle silky upper edge
        var bronzeStage = pinStereoNode(ctx.createGain());
        bronzeStage.gain.setValueAtTime(0.72 / (1 + 0.22 * Math.max(0, bellBodyShift)), now);

        var bellBodyEQ = ctx.createBiquadFilter();
        bellBodyEQ.type = 'peaking';
        bellBodyEQ.frequency.setValueAtTime(clamp(safeFreq, 40, nyquistLimit * 0.85), baseTime);
        bellBodyEQ.Q.setValueAtTime(2.4 + 0.7 * bellBodyShift, baseTime);
        bellBodyEQ.gain.setValueAtTime(2.2 + 1.4 * bellBodyShift, baseTime);

        var bellTiltShelf = ctx.createBiquadFilter();
        bellTiltShelf.type = 'highshelf';
        bellTiltShelf.frequency.setValueAtTime(clamp(safeFreq * 4.2, 500, nyquistLimit * 0.75), baseTime);
        bellTiltShelf.gain.setValueAtTime(-4.5 + 6.0 * actualForce - 3.0 * bellBodyShift, baseTime);

        var bellWarmLP = ctx.createBiquadFilter();
        bellWarmLP.type = 'lowpass';
        bellWarmLP.frequency.setValueAtTime(
          clamp((safeFreq * 9.0 + 2800) * Math.pow(0.88, bellBodyShift), 4200, Math.min(13000, nyquistLimit)),
          baseTime
        );
        bellWarmLP.Q.setValueAtTime(0.55, baseTime);

        bronzeStage.connect(bellBodyEQ);
        bellBodyEQ.connect(bellTiltShelf);
        bellTiltShelf.connect(bellWarmLP);
        bellWarmLP.connect(voiceRoot);
        nodesToDisconnect.push(bronzeStage, bellBodyEQ, bellTiltShelf, bellWarmLP);

        // Cavity warmth (0.500x) for medium-to-large bells
        var cavityWeight = computeCavityWeight(safeFreq, bellBodyShift);
        if (cavityWeight > 0.02) {
          var cavPeak = 0.075 * cavityWeight * velAmp * Math.pow(actualForce, 0.95);
          scheduleBeatPair(bronzeStage, 'cav', {
            freq: safeFreq * 0.5,
            peak: cavPeak,
            attack: 0.055,
            tau: bellTau0 * 0.92,
            twoStage: true,
            pan: 0
          }, {
            attack: 0.062,
            tau: bellTau0 * 0.87,
            twoStage: true,
            delay: 0.002 + Math.random() * 0.003,
            pan: 0
          }, sizeMix, actualBeatHz, bellBeatDepth, hasBeating);
        }

        // Empirical 11-mode cast bronze shell modal bank (Korean temple bell <-> Japanese orin)
        // m0 (0,2): fundamental hum
        var m0Peak = 0.46 * velAmp;
        var m0Att = lerp(0.016, 0.011, sizeMix) * (1 + 0.22 * bellBodyShift);
        scheduleBeatPair(bronzeStage, 'm0', {
          freq: safeFreq,
          startFreq: safeFreq * (1 + 0.0018 * actualForce),
          glideSec: 0.075,
          peak: m0Peak,
          attack: m0Att,
          tau: bellTau0,
          twoStage: true,
          pan: 0
        }, {
          attack: m0Att + 0.003,
          tau: bellTau0 * 0.94,
          twoStage: true,
          delay: 0.002 + Math.random() * 0.003,
          pan: 0
        }, sizeMix, actualBeatHz, bellBeatDepth, hasBeating);

        // m_a (1,1): warm lower-mid axial bronze mode filling 1.0x..2.6x gap
        var maFreq = safeFreq * jitterRatio(lerp(1.48, 1.54, sizeMix), 0.005);
        var maPeak = lerp(0.085, 0.048, sizeMix) * velAmp * Math.pow(actualForce, 0.35) * bellLowerMult * modalExcite(1, 0.4);
        var maTau = bellOtTau0 * 0.34;
        scheduleBeatPair(bronzeStage, 'm_a', {
          freq: maFreq,
          peak: maPeak,
          attack: 0.048,
          tau: maTau,
          pan: -0.03
        }, {
          attack: 0.052,
          tau: maTau * 0.92,
          delay: 0.002 + Math.random() * 0.003,
          pan: -0.03
        }, sizeMix, actualBeatHz, bellBeatDepth, hasBeating);

        // m_b: cast shoulder prime/octave bronze mode
        var mbFreq = safeFreq * jitterRatio(lerp(1.985, 2.025, sizeMix), 0.004);
        var mbPeak = lerp(0.095, 0.062, sizeMix) * velAmp * Math.pow(actualForce, 0.38) * modalExcite(2, 1.1);
        var mbTau = bellOtTau0 * 0.29;
        scheduleBeatPair(bronzeStage, 'm_b', {
          freq: mbFreq,
          peak: mbPeak,
          attack: 0.036,
          tau: mbTau,
          pan: 0.03
        }, {
          attack: 0.040,
          tau: mbTau * 0.91,
          delay: 0.002 + Math.random() * 0.003,
          pan: 0.03
        }, sizeMix, actualBeatHz, bellBeatDepth, hasBeating);

        // m1 (0,3): signature bronze singing overtone with delayed bloom (exact center ratio preserved)
        var m1Freq = safeFreq * lerp(2.635, 2.865, sizeMix);
        var m1Peak = lerp(0.27, 0.30, sizeMix) * velAmp * Math.pow(actualForce, 0.25);
        var m1Att = lerp(0.068, 0.052, sizeMix) * (1 + 0.22 * bellBodyShift);
        var m1Tau = bellOtTau0 * lerp(0.31, 0.34, sizeMix);
        scheduleBeatPair(bronzeStage, 'm1', {
          freq: m1Freq,
          peak: m1Peak,
          attack: m1Att,
          tau: m1Tau,
          twoStage: true,
          pan: -0.03
        }, {
          attack: m1Att + 0.004,
          tau: m1Tau * 0.92,
          twoStage: true,
          delay: 0.002 + Math.random() * 0.004,
          pan: -0.03
        }, sizeMix, actualBeatHz, bellBeatDepth, hasBeating);

        // m2 (1,2): cylindrical barrel shoulder mode
        var m2Freq = safeFreq * lerp(2.938, 3.04, sizeMix);
        var m2Peak = lerp(0.22, 0.095, sizeMix) * velAmp * Math.pow(actualForce, 0.38) * bellLowerMult * modalExcite(2, 0.2);
        var m2Att = lerp(0.048, 0.025, sizeMix);
        var m2Tau = bellOtTau0 * lerp(0.24, 0.20, sizeMix);
        scheduleBeatPair(bronzeStage, 'm2', {
          freq: m2Freq,
          peak: m2Peak,
          attack: m2Att,
          tau: m2Tau,
          pan: -0.02
        }, {
          attack: m2Att + 0.003,
          tau: m2Tau * 0.89,
          delay: 0.002 + Math.random() * 0.004,
          pan: -0.02
        }, sizeMix, actualBeatHz, bellBeatDepth, hasBeating);

        // m3 (1,3): mid-barrel resonance
        var m3Freq = safeFreq * 3.542;
        var m3Peak = lerp(0.12, 0.065, sizeMix) * velAmp * Math.pow(actualForce, 0.42) * bellLowerMult * modalExcite(3, 0.9);
        var m3Tau = bellOtTau0 * lerp(0.23, 0.18, sizeMix);
        scheduleBeatPair(bronzeStage, 'm3', {
          freq: m3Freq,
          peak: m3Peak,
          attack: 0.042,
          tau: m3Tau,
          pan: 0.04
        }, {
          attack: 0.046,
          tau: m3Tau * 0.92,
          delay: 0.002 + Math.random() * 0.003,
          pan: 0.04
        }, sizeMix, actualBeatHz, bellBeatDepth, hasBeating);

        // m_c1 (1,4): inharmonic cast-shell cluster companion
        var mc1Freq = safeFreq * jitterRatio(lerp(4.06, 4.14, sizeMix), 0.009);
        var mc1Peak = lerp(0.092, 0.056, sizeMix) * velAmp * Math.pow(actualForce, 0.50) * airRolloff(mc1Freq) * modalExcite(4, 0.5);
        var mc1Tau = bellOtTau0 * 0.17;
        scheduleBeatPair(bronzeStage, 'm_c1', {
          freq: mc1Freq,
          peak: mc1Peak,
          attack: 0.030,
          tau: mc1Tau,
          pan: 0.05
        }, {
          attack: 0.033,
          tau: mc1Tau * 0.89,
          delay: 0.001 + Math.random() * 0.003,
          pan: 0.05
        }, sizeMix, actualBeatHz, bellBeatDepth, hasBeating);

        // m4 (0,4): warm bronze upper chord
        var m4Freq = safeFreq * lerp(4.32, 4.41, sizeMix);
        var m4Peak = lerp(0.20, 0.105, sizeMix) * velAmp * Math.pow(actualForce, 0.52) * bellLowerMult * modalExcite(4, 1.7);
        var m4Tau = bellOtTau0 * lerp(0.21, 0.17, sizeMix);
        scheduleBeatPair(bronzeStage, 'm4', {
          freq: m4Freq,
          peak: m4Peak,
          attack: 0.026,
          tau: m4Tau,
          pan: 0.04
        }, {
          attack: 0.029,
          tau: m4Tau * 0.90,
          delay: 0.001 + Math.random() * 0.003,
          pan: 0.04
        }, sizeMix, actualBeatHz, bellBeatDepth, hasBeating);

        // m_c2 (2,2): asymmetric bronze shimmer cluster
        var mc2Freq = safeFreq * jitterRatio(lerp(4.82, 4.95, sizeMix), 0.011);
        var mc2Peak = lerp(0.072, 0.052, sizeMix) * velAmp * Math.pow(actualForce, 0.62) * airRolloff(mc2Freq) * bellUpperMult * modalExcite(3, 2.3);
        var mc2Tau = bellOtTau0 * 0.14;
        scheduleBeatPair(bronzeStage, 'm_c2', {
          freq: mc2Freq,
          peak: mc2Peak,
          attack: 0.022,
          tau: mc2Tau,
          pan: -0.05
        }, {
          attack: 0.025,
          tau: mc2Tau * 0.87,
          delay: 0.001 + Math.random() * 0.003,
          pan: -0.05
        }, sizeMix, actualBeatHz, bellBeatDepth, hasBeating);

        // m5 (0,5): bright cast-bronze ring & lively doublet shimmer
        var m5Freq = safeFreq * lerp(5.385, 5.445, sizeMix);
        var m5Peak = lerp(0.15, 0.16, sizeMix) * velAmp * Math.pow(actualForce, 0.65) * airRolloff(m5Freq) * bellUpperMult * modalExcite(5, 0.3);
        var m5Tau = bellOtTau0 * lerp(0.155, 0.125, sizeMix);
        scheduleBeatPair(bronzeStage, 'm5', {
          freq: m5Freq,
          peak: m5Peak,
          attack: 0.012,
          tau: m5Tau,
          pan: -0.06
        }, {
          attack: 0.014,
          tau: m5Tau * 0.86,
          delay: 0.001 + Math.random() * 0.003,
          pan: -0.06
        }, sizeMix, actualBeatHz, bellBeatDepth, hasBeating);

        // m_c3 (2,3): upper inharmonic bronze halo
        var mc3Freq = safeFreq * jitterRatio(lerp(5.92, 6.08, sizeMix), 0.012);
        var mc3Peak = 0.058 * velAmp * Math.pow(actualForce, 0.78) * airRolloff(mc3Freq) * bellUpperMult * modalExcite(5, 1.9);
        schedulePartial(bronzeStage, {
          freq: mc3Freq,
          peak: mc3Peak,
          attack: 0.015,
          tau: bellOtTau0 * 0.105,
          pan: -0.06
        });

        // m6 (0,6)
        var m6Freq = safeFreq * lerp(6.51, 6.72, sizeMix);
        var m6Peak = lerp(0.085, 0.055, sizeMix) * velAmp * Math.pow(actualForce, 0.85) * airRolloff(m6Freq) * bellUpperMult * modalExcite(6, 0.8);
        scheduleBeatPair(bronzeStage, 'm6', {
          freq: m6Freq,
          peak: m6Peak,
          attack: 0.008,
          tau: bellOtTau0 * 0.095,
          pan: 0.06
        }, {
          attack: 0.010,
          tau: bellOtTau0 * 0.088,
          delay: 0.001 + Math.random() * 0.002,
          pan: 0.06
        }, sizeMix, actualBeatHz, bellBeatDepth, hasBeating);

        // m_c4: upper metallic companion
        var mc4Freq = safeFreq * jitterRatio(6.95, 0.014);
        var mc4Peak = 0.048 * velAmp * Math.pow(actualForce, 0.98) * airRolloff(mc4Freq) * bellUpperMult * modalExcite(6, 2.5);
        schedulePartial(bronzeStage, {
          freq: mc4Freq,
          peak: mc4Peak,
          attack: 0.006,
          tau: bellOtTau0 * 0.064,
          pan: 0.06
        });

        // m7 (0,7)
        var m7Freq = safeFreq * 7.35;
        var m7Peak = lerp(0.095, 0.080, sizeMix) * velAmp * Math.pow(actualForce, 0.95) * airRolloff(m7Freq) * bellUpperMult * modalExcite(7, 1.4);
        var m7Tau = bellOtTau0 * 0.078;
        scheduleBeatPair(bronzeStage, 'm7', {
          freq: m7Freq,
          peak: m7Peak,
          attack: 0.005,
          tau: m7Tau,
          pan: 0.07
        }, {
          attack: 0.006,
          tau: m7Tau * 0.85,
          delay: 0.001 + Math.random() * 0.002,
          pan: 0.07
        }, sizeMix, actualBeatHz, bellBeatDepth, hasBeating);

        // m8..m10: high metallic splash choir
        var m8Freq = safeFreq * lerp(8.64, 8.35, sizeMix);
        schedulePartial(bronzeStage, {
          freq: m8Freq,
          peak: 0.055 * velAmp * Math.pow(actualForce, 1.15) * airRolloff(m8Freq) * bellUpperMult * modalExcite(8, 0.6),
          attack: 0.004,
          tau: bellOtTau0 * 0.052,
          pan: -0.07
        });

        var m9Freq = safeFreq * lerp(10.55, 9.60, sizeMix);
        schedulePartial(bronzeStage, {
          freq: m9Freq,
          peak: 0.042 * velAmp * Math.pow(actualForce, 1.30) * airRolloff(m9Freq) * bellUpperMult * modalExcite(9, 1.2),
          attack: 0.003,
          tau: bellOtTau0 * 0.036,
          pan: 0.08
        });

        var m10Freq = safeFreq * 12.10;
        schedulePartial(bronzeStage, {
          freq: m10Freq,
          peak: 0.030 * velAmp * Math.pow(actualForce, 1.45) * airRolloff(m10Freq) * bellUpperMult * modalExcite(10, 2.1),
          attack: 0.0025,
          tau: bellOtTau0 * 0.024,
          pan: -0.08
        });

        // Wooden striker / mallet thump
        var thumpOsc = ctx.createOscillator();
        thumpOsc.type = 'sine';
        thumpOsc.frequency.setValueAtTime(Math.max(48, safeFreq * lerp(0.85, 0.52, sizeMix)), baseTime);
        thumpOsc.frequency.exponentialRampToValueAtTime(Math.max(36, safeFreq * lerp(0.42, 0.26, sizeMix)), baseTime + 0.065);

        var thumpLP = ctx.createBiquadFilter();
        thumpLP.type = 'lowpass';
        thumpLP.frequency.setValueAtTime(420, baseTime);

        var thumpPeak = Math.max(0.0002, 0.20 * Math.pow(actualForce, 1.35) * (1 + 0.40 * bellBodyShift));
        var thumpGain = ctx.createGain();
        thumpGain.gain.setValueAtTime(0.0, now);
        thumpGain.gain.setValueAtTime(0.0, baseTime);
        thumpGain.gain.linearRampToValueAtTime(thumpPeak, baseTime + 0.005);
        thumpGain.gain.exponentialRampToValueAtTime(0.0002, baseTime + 0.085);
        thumpGain.gain.linearRampToValueAtTime(0.0, baseTime + 0.105);

        thumpOsc.connect(thumpLP);
        thumpLP.connect(thumpGain);
        thumpGain.connect(voiceRoot);
        thumpOsc.start(baseTime);
        thumpOsc.stop(baseTime + 0.12);
        nodesToStop.push(thumpOsc);
        nodesToDisconnect.push(thumpOsc, thumpLP, thumpGain);

        // Dual-band wood body & bronze rim contact transient
        var bellNoiseBuf = self.ensureNoiseBuffer();
        if (bellNoiseBuf) {
          var woodNoise = ctx.createBufferSource();
          woodNoise.buffer = bellNoiseBuf;

          var woodBP = ctx.createBiquadFilter();
          woodBP.type = 'bandpass';
          woodBP.frequency.setValueAtTime(
            clamp(lerp(520, 1150, sizeMix) * Math.pow(0.78, bellBodyShift), 260, Math.min(1800, nyquistLimit)),
            baseTime
          );
          woodBP.Q.setValueAtTime(1.8, baseTime);

          var woodGain = ctx.createGain();
          woodGain.gain.setValueAtTime(0.0, now);
          woodGain.gain.setValueAtTime(0.0, baseTime);
          woodGain.gain.linearRampToValueAtTime(Math.max(0.0002, 0.048 * Math.pow(actualForce, 1.65)), baseTime + 0.003);
          woodGain.gain.exponentialRampToValueAtTime(0.0002, baseTime + 0.037);
          woodGain.gain.linearRampToValueAtTime(0.0, baseTime + 0.052);

          woodNoise.connect(woodBP);
          woodBP.connect(woodGain);
          woodGain.connect(voiceRoot);
          woodNoise.start(baseTime);
          woodNoise.stop(baseTime + 0.06);
          nodesToStop.push(woodNoise);
          nodesToDisconnect.push(woodNoise, woodBP, woodGain);

          var rimNoise = ctx.createBufferSource();
          rimNoise.buffer = bellNoiseBuf;

          var rimBP = ctx.createBiquadFilter();
          rimBP.type = 'bandpass';
          rimBP.frequency.setValueAtTime(clamp(safeFreq * 3.8, 1200, Math.min(4800, nyquistLimit)), baseTime);
          rimBP.Q.setValueAtTime(2.2, baseTime);

          var rimGain = ctx.createGain();
          rimGain.gain.setValueAtTime(0.0, now);
          rimGain.gain.setValueAtTime(0.0, baseTime);
          rimGain.gain.linearRampToValueAtTime(Math.max(0.0002, 0.034 * Math.pow(actualForce, 2.0)), baseTime + 0.002);
          rimGain.gain.exponentialRampToValueAtTime(0.0002, baseTime + 0.020);
          rimGain.gain.linearRampToValueAtTime(0.0, baseTime + 0.032);

          rimNoise.connect(rimBP);
          rimBP.connect(rimGain);
          rimGain.connect(voiceRoot);
          rimNoise.start(baseTime);
          rimNoise.stop(baseTime + 0.04);
          nodesToStop.push(rimNoise);
          nodesToDisconnect.push(rimNoise, rimBP, rimGain);
        }
      } else if (activeTimbre === 'bowl') {
        // Empirical Tibetan / Himalayan singing bowl mallet strike
        var bowlBodyShift = self.getBodySize('bowl');
        var bowlTauMult = computeBodyTauMult(bowlBodyShift);
        var bowl2fMult = Math.pow(1.45, bowlBodyShift);
        var bowlUpperMult = Math.pow(0.76, bowlBodyShift);
        actualForce = clamp(requestedForce * (0.95 + Math.random() * 0.10), 0.18, 1.0);
        var bowlVelAmp = 0.26 + 0.74 * Math.pow(actualForce, 1.25);
        var bowlSizeMix = computeEffectiveSizeMix(safeFreq, bowlBodyShift);
        var bowlT60 = decay * computeFreqDecayMult(safeFreq, 'bowl') * bowlTauMult;
        var bowlTau0 = bowlT60 / LN_1000;
        var bowlOtTau0 = bowlTau0 * 0.90;
        actualBeatHz = computeActiveBeatHz(self, safeFreq, 'bowl', bowlBodyShift);
        if (self._legacyBeatingMode) {
          actualBeatHz *= (0.94 + Math.random() * 0.12);
        }
        var bowlBeatDepth = self.beatDepth;
        var bowlHasBeating = actualBeatHz > BEAT_RATE_EPS && bowlBeatDepth > BEAT_DEPTH_EPS;

        var bowlStage = pinStereoNode(ctx.createGain());
        bowlStage.gain.setValueAtTime(1.0 / (1 + 0.14 * Math.max(0, bowlBodyShift)), now);

        var bowlBodyEQ = ctx.createBiquadFilter();
        bowlBodyEQ.type = 'peaking';
        bowlBodyEQ.frequency.setValueAtTime(clamp(safeFreq, 40, nyquistLimit * 0.85), baseTime);
        bowlBodyEQ.Q.setValueAtTime(3.0 + 0.9 * bowlBodyShift, baseTime);
        bowlBodyEQ.gain.setValueAtTime(2.8 + 1.6 * bowlBodyShift, baseTime);

        var bowlHarshDip = ctx.createBiquadFilter();
        bowlHarshDip.type = 'peaking';
        bowlHarshDip.frequency.setValueAtTime(clamp(Math.max(safeFreq * 3.8, 2300), 2300, 3200), baseTime);
        bowlHarshDip.Q.setValueAtTime(0.85, baseTime);
        bowlHarshDip.gain.setValueAtTime(-3.0, baseTime);

        var bowlWarmLP = ctx.createBiquadFilter();
        bowlWarmLP.type = 'lowpass';
        bowlWarmLP.frequency.setValueAtTime(
          clamp((safeFreq * 4.8 + 1100) * Math.pow(0.86, bowlBodyShift), 2100, Math.min(6200, nyquistLimit)),
          baseTime
        );
        bowlWarmLP.Q.setValueAtTime(0.55, baseTime);

        var bowlShelf = ctx.createBiquadFilter();
        bowlShelf.type = 'highshelf';
        bowlShelf.frequency.setValueAtTime(clamp(safeFreq * 4.5, 600, nyquistLimit * 0.75), baseTime);
        bowlShelf.gain.setValueAtTime(-4.5 + 4.2 * actualForce - 2.8 * bowlBodyShift, baseTime);

        bowlStage.connect(bowlBodyEQ);
        bowlBodyEQ.connect(bowlHarshDip);
        bowlHarshDip.connect(bowlWarmLP);
        bowlWarmLP.connect(bowlShelf);
        bowlShelf.connect(voiceRoot);
        nodesToDisconnect.push(bowlStage, bowlBodyEQ, bowlHarshDip, bowlWarmLP, bowlShelf);

        // Hollow vessel sub-cavity warmth (0.500x)
        var bowlCavityWeight = computeCavityWeight(safeFreq, bowlBodyShift);
        if (bowlCavityWeight > 0.02) {
          schedulePartial(bowlStage, {
            freq: safeFreq * 0.5,
            peak: 0.042 * bowlCavityWeight * bowlVelAmp,
            attack: 0.055,
            tau: bowlTau0 * 0.90,
            twoStage: true,
            pan: 0
          });
        }

        // (2,0) fundamental doublet
        var b20Peak = 0.42 * bowlVelAmp;
        scheduleBeatPair(bowlStage, 'b20', {
          freq: safeFreq,
          startFreq: safeFreq * (1 + 0.0014 * actualForce),
          glideSec: 0.065,
          peak: b20Peak,
          attack: 0.026,
          tau: bowlTau0,
          twoStage: true,
          pan: 0
        }, {
          attack: 0.029,
          tau: bowlTau0 * 0.95,
          twoStage: true,
          delay: 0.002 + Math.random() * 0.003,
          pan: 0
        }, bowlSizeMix, actualBeatHz, bowlBeatDepth, bowlHasBeating);

        // Stick-slip harmonic 2.000x
        var b2fPeak = lerp(0.055, 0.025, bowlSizeMix) * bowlVelAmp * Math.pow(actualForce, 0.45) * bowl2fMult;
        scheduleBeatPair(bowlStage, 'b2f', {
          freq: safeFreq * 2.0,
          peak: b2fPeak,
          attack: 0.028,
          tau: bowlOtTau0 * 0.32,
          pan: -0.02
        }, {
          attack: 0.031,
          tau: bowlOtTau0 * 0.30,
          delay: 0.002 + Math.random() * 0.003,
          pan: -0.02
        }, bowlSizeMix, actualBeatHz, bowlBeatDepth, bowlHasBeating);

        // (3,0) singing overtone doublet
        var b30Freq = safeFreq * lerp(2.98, 2.88, bowlSizeMix);
        var b30Peak = 0.25 * bowlVelAmp * Math.pow(actualForce, 0.35) * airRolloff(b30Freq) * bowlUpperMult;
        var b30Att = 0.078 * (1 + 0.25 * bowlBodyShift);
        var b30Tau = bowlOtTau0 * 0.28;
        scheduleBeatPair(bowlStage, 'b30', {
          freq: b30Freq,
          peak: b30Peak,
          attack: b30Att,
          tau: b30Tau,
          pan: 0
        }, {
          attack: b30Att + 0.004,
          tau: b30Tau * 0.92,
          delay: 0.002 + Math.random() * 0.004,
          pan: 0
        }, bowlSizeMix, actualBeatHz, bowlBeatDepth, bowlHasBeating);

        // (4,0) upper singing shimmer doublet
        var b40Freq = safeFreq * lerp(5.82, 5.52, bowlSizeMix);
        var b40Peak = 0.14 * bowlVelAmp * Math.pow(actualForce, 0.85) * airRolloff(b40Freq) * bowlUpperMult;
        var b40Tau = bowlOtTau0 * 0.095;
        scheduleBeatPair(bowlStage, 'b40', {
          freq: b40Freq,
          peak: b40Peak,
          attack: 0.016,
          tau: b40Tau,
          pan: 0.05
        }, {
          attack: 0.019,
          tau: b40Tau * 0.88,
          delay: 0.001 + Math.random() * 0.003,
          pan: 0.05
        }, bowlSizeMix, actualBeatHz, bowlBeatDepth, bowlHasBeating);

        // (5,0) & (6,0) airy rim overtones
        var b50Freq = safeFreq * lerp(9.15, 8.62, bowlSizeMix);
        var b50Peak = 0.055 * bowlVelAmp * Math.pow(actualForce, 1.35) * airRolloff(b50Freq) * bowlUpperMult;
        scheduleBeatPair(bowlStage, 'b50', {
          freq: b50Freq,
          peak: b50Peak,
          attack: 0.006,
          tau: bowlOtTau0 * 0.042,
          pan: -0.06
        }, {
          attack: 0.008,
          tau: bowlOtTau0 * 0.039,
          delay: 0.001 + Math.random() * 0.002,
          pan: -0.06
        }, bowlSizeMix, actualBeatHz, bowlBeatDepth, bowlHasBeating);

        var b60Freq = safeFreq * 13.20;
        schedulePartial(bowlStage, {
          freq: b60Freq,
          peak: 0.024 * bowlVelAmp * Math.pow(actualForce, 1.8) * airRolloff(b60Freq) * bowlUpperMult,
          attack: 0.003,
          tau: bowlOtTau0 * 0.018,
          pan: 0.07
        });

        // Soft suede / felt puja mallet excitation routed through vessel body resonator
        var feltOsc = ctx.createOscillator();
        feltOsc.type = 'sine';
        feltOsc.frequency.setValueAtTime(Math.max(50, safeFreq * 0.72), baseTime);
        feltOsc.frequency.exponentialRampToValueAtTime(Math.max(38, safeFreq * 0.40), baseTime + 0.055);

        var feltLP = ctx.createBiquadFilter();
        feltLP.type = 'lowpass';
        feltLP.frequency.setValueAtTime(210, baseTime);

        var feltGain = ctx.createGain();
        feltGain.gain.setValueAtTime(0.0, now);
        feltGain.gain.setValueAtTime(0.0, baseTime);
        feltGain.gain.linearRampToValueAtTime(
          Math.max(0.0002, 0.072 * Math.pow(actualForce, 1.3) * (1 + 0.35 * bowlBodyShift)),
          baseTime + 0.012
        );
        feltGain.gain.exponentialRampToValueAtTime(0.0002, baseTime + 0.088);
        feltGain.gain.linearRampToValueAtTime(0.0, baseTime + 0.106);

        feltOsc.connect(feltLP);
        feltLP.connect(feltGain);
        feltGain.connect(bowlStage);
        feltOsc.start(baseTime);
        feltOsc.stop(baseTime + 0.118);
        nodesToStop.push(feltOsc);
        nodesToDisconnect.push(feltOsc, feltLP, feltGain);

        var bowlNoiseBuf = self.ensureNoiseBuffer();
        if (bowlNoiseBuf) {
          var suedeNoise = ctx.createBufferSource();
          suedeNoise.buffer = bowlNoiseBuf;

          var suedeBP = ctx.createBiquadFilter();
          suedeBP.type = 'bandpass';
          suedeBP.frequency.setValueAtTime(clamp(lerp(400, 740, bowlSizeMix), 300, Math.min(1100, nyquistLimit)), baseTime);
          suedeBP.Q.setValueAtTime(1.4, baseTime);

          var suedeGain = ctx.createGain();
          suedeGain.gain.setValueAtTime(0.0, now);
          suedeGain.gain.setValueAtTime(0.0, baseTime);
          suedeGain.gain.linearRampToValueAtTime(Math.max(0.0002, 0.015 * Math.pow(actualForce, 1.6)), baseTime + 0.008);
          suedeGain.gain.exponentialRampToValueAtTime(0.0002, baseTime + 0.050);
          suedeGain.gain.linearRampToValueAtTime(0.0, baseTime + 0.066);

          suedeNoise.connect(suedeBP);
          suedeBP.connect(suedeGain);
          suedeGain.connect(bowlStage);
          suedeNoise.start(baseTime);
          suedeNoise.stop(baseTime + 0.074);
          nodesToStop.push(suedeNoise);
          nodesToDisconnect.push(suedeNoise, suedeBP, suedeGain);
        }
      } else {
        // Empirical acoustic tuning fork physical model
        var forkBodyShift = self.getBodySize('fork');
        var forkTauMult = computeBodyTauMult(forkBodyShift);
        var forkStemMult = Math.pow(2.1, forkBodyShift);
        var forkClangMult = Math.pow(0.55, forkBodyShift);
        actualForce = clamp(requestedForce * (0.94 + Math.random() * 0.12), 0.18, 1.0);
        var angleFactor = 0.72 + Math.random() * 0.56;
        var forkVelAmp = 0.26 + 0.74 * Math.pow(actualForce, 1.28);
        var forkBaseSizeMix = computeSizeMix(safeFreq);
        var forkSizeMix = computeEffectiveSizeMix(safeFreq, forkBodyShift);
        var forkT60 = decay * computeFreqDecayMult(safeFreq, 'fork') * forkTauMult;
        var forkTau0 = forkT60 / LN_1000;
        var forkOtTau0 = forkTau0 * 0.90;
        actualBeatHz = computeActiveBeatHz(self, safeFreq, 'fork', forkBodyShift);
        if (self._legacyBeatingMode) {
          actualBeatHz *= (0.92 + Math.random() * 0.16);
        }
        var forkBeatDepth = self.beatDepth;
        var forkHasBeating = actualBeatHz > BEAT_RATE_EPS && forkBeatDepth > BEAT_DEPTH_EPS;

        // Core Q-factor body resonance + gentle upper-edge smoothing
        var forkToneBus = pinStereoNode(ctx.createGain());
        forkToneBus.gain.setValueAtTime(1.0, now);

        var forkBodyEQ = ctx.createBiquadFilter();
        forkBodyEQ.type = 'peaking';
        forkBodyEQ.frequency.setValueAtTime(clamp(safeFreq, 40, nyquistLimit * 0.85), baseTime);
        forkBodyEQ.Q.setValueAtTime(4.0 + 0.9 * forkBodyShift, baseTime);
        forkBodyEQ.gain.setValueAtTime(2.0 + 0.9 * forkBodyShift, baseTime);

        var forkWarmLP = ctx.createBiquadFilter();
        forkWarmLP.type = 'lowpass';
        forkWarmLP.frequency.setValueAtTime(clamp(safeFreq * 7.2 + 2400, 3200, Math.min(12000, nyquistLimit)), baseTime);
        forkWarmLP.Q.setValueAtTime(0.55, baseTime);

        forkToneBus.connect(forkBodyEQ);
        forkBodyEQ.connect(forkWarmLP);
        forkWarmLP.connect(voiceRoot);
        nodesToDisconnect.push(forkToneBus, forkBodyEQ, forkWarmLP);

        // Gentle quadrupole acoustic-lobe drift across the stereo field
        var forkStage = forkToneBus;
        if (typeof ctx.createStereoPanner === 'function') {
          var lobePanner = ctx.createStereoPanner();
          lobePanner.channelCount = 2;
          lobePanner.channelCountMode = 'explicit';
          lobePanner.channelInterpretation = 'speakers';
          lobePanner.pan.setValueAtTime(0, baseTime);

          var lobeLfo = ctx.createOscillator();
          lobeLfo.type = 'sine';
          lobeLfo.frequency.setValueAtTime(0.105, baseTime);

          var lobeDepth = ctx.createGain();
          lobeDepth.gain.setValueAtTime(0.035, baseTime);

          lobeLfo.connect(lobeDepth);
          lobeDepth.connect(lobePanner.pan);
          lobePanner.connect(forkToneBus);

          lobeLfo.start(baseTime);
          pendingLobeLfo = lobeLfo;

          nodesToStop.push(lobeLfo);
          nodesToDisconnect.push(lobeLfo, lobeDepth, lobePanner);
          forkStage = lobePanner;
        }

        // S1: pure high-Q fundamental doublet
        var f1Peak = 0.46 * forkVelAmp;
        var twinPan = 0;
        scheduleBeatPair(forkStage, 'f1', {
          freq: safeFreq,
          startFreq: safeFreq * (1 + 0.0011 * actualForce),
          glideSec: 0.038,
          peak: f1Peak,
          attack: 0.005,
          tau: forkTau0,
          twoStage: true
        }, {
          attack: 0.007,
          tau: forkTau0 * 0.985,
          twoStage: true,
          delay: 0.001 + Math.random() * 0.003,
          pan: twinPan
        }, forkSizeMix, actualBeatHz, forkBeatDepth, forkHasBeating);

        // Stem-coupled nonlinear 2.000x harmonic (stronger on low forks, delicate on high forks)
        var f2Peak = lerp(0.115, 0.022, forkSizeMix) * Math.pow(actualForce, 1.85) * forkVelAmp * forkStemMult;
        scheduleBeatPair(forkStage, 'f2', {
          freq: safeFreq * 2.0,
          peak: f2Peak,
          attack: 0.007,
          tau: forkOtTau0 * 0.41,
          pan: -0.02
        }, {
          attack: 0.009,
          tau: forkOtTau0 * 0.39,
          delay: 0.001 + Math.random() * 0.003,
          pan: -0.02
        }, forkSizeMix, actualBeatHz, forkBeatDepth, forkHasBeating);

        // Faint stem 3.000x harmonic
        var f3Peak = lerp(0.032, 0.005, forkSizeMix) * Math.pow(actualForce, 2.35) * forkVelAmp * forkStemMult;
        scheduleBeatPair(forkStage, 'f3', {
          freq: safeFreq * 3.0,
          peak: f3Peak,
          attack: 0.005,
          tau: forkOtTau0 * 0.26,
          pan: 0.02
        }, {
          attack: 0.007,
          tau: forkOtTau0 * 0.24,
          delay: 0.001 + Math.random() * 0.003,
          pan: 0.02
        }, forkSizeMix, actualBeatHz, forkBeatDepth, forkHasBeating);

        // Euler-Bernoulli 1st clang doublet (~6.14 - 6.21x)
        var clangRatio = lerp(6.21, 6.14, forkSizeMix);
        var clangFreq = safeFreq * clangRatio;
        var clangTau = clamp(forkOtTau0 * 0.068, 0.05, 0.38) * (0.75 + 0.40 * actualForce);
        var clangPeak = lerp(0.135, 0.068, forkBaseSizeMix) * Math.pow(actualForce, 1.85) * angleFactor * forkVelAmp * airRolloff(clangFreq) * forkClangMult;
        if (clangFreq < nyquistLimit && clangPeak >= 0.0001) {
          scheduleBeatPair(forkStage, 'clang', {
            freq: clangFreq,
            peak: clangPeak,
            attack: 0.0025,
            tau: clangTau,
            pan: 0.04
          }, {
            attack: 0.003,
            tau: clangTau * 0.88,
            delay: 0.0005 + Math.random() * 0.002,
            pan: 0.04
          }, forkSizeMix, actualBeatHz, forkBeatDepth, forkHasBeating);
        }

        // Nonlinear intermodulation difference/sum sidebands (clangRatio -/+ 1) on firm strikes
        if (actualForce > 0.35) {
          var imScale = lerp(1.0, 0.35, forkSizeMix) * Math.pow(actualForce, 2.2) * forkVelAmp * forkClangMult;
          var imDiffFreq = safeFreq * (clangRatio - 1.0);
          var imSumFreq = safeFreq * (clangRatio + 1.0);
          schedulePartial(forkStage, {
            freq: imDiffFreq,
            peak: 0.012 * imScale * airRolloff(imDiffFreq),
            attack: 0.003,
            tau: clangTau * 0.72,
            pan: -0.04
          });
          schedulePartial(forkStage, {
            freq: imSumFreq,
            peak: 0.018 * imScale * airRolloff(imSumFreq),
            attack: 0.003,
            tau: clangTau * 0.72,
            pan: 0.04
          });
        }

        // Euler-Bernoulli 2nd clang shimmer (17.12x)
        var shimmerFreq = safeFreq * 17.12;
        if (shimmerFreq < Math.min(15500, nyquistLimit)) {
          schedulePartial(forkStage, {
            freq: shimmerFreq,
            peak: 0.042 * Math.pow(actualForce, 2.15) * angleFactor * forkVelAmp * airRolloff(shimmerFreq) * forkClangMult,
            attack: 0.0018,
            tau: clamp(forkTau0 * 0.022, 0.025, 0.14),
            pan: -0.05
          });
        }

        // Rubber activator / knee strike transient
        var rubOsc = ctx.createOscillator();
        rubOsc.type = 'sine';
        rubOsc.frequency.setValueAtTime(clamp(safeFreq * 0.75, 130, 320), baseTime);
        rubOsc.frequency.exponentialRampToValueAtTime(clamp(safeFreq * 0.42, 85, 190), baseTime + 0.022);

        var rubGain = ctx.createGain();
        rubGain.gain.setValueAtTime(0.0, now);
        rubGain.gain.setValueAtTime(0.0, baseTime);
        rubGain.gain.linearRampToValueAtTime(
          Math.max(0.0002, 0.036 * Math.pow(actualForce, 1.7) * (1 + 0.45 * forkBodyShift)),
          baseTime + 0.003
        );
        rubGain.gain.exponentialRampToValueAtTime(0.0002, baseTime + 0.027);
        rubGain.gain.linearRampToValueAtTime(0.0, baseTime + 0.038);

        rubOsc.connect(rubGain);
        rubGain.connect(voiceRoot);
        rubOsc.start(baseTime);
        rubOsc.stop(baseTime + 0.045);
        nodesToStop.push(rubOsc);
        nodesToDisconnect.push(rubOsc, rubGain);

        var forkNoiseBuf = self.ensureNoiseBuffer();
        if (forkNoiseBuf) {
          var tipNoise = ctx.createBufferSource();
          tipNoise.buffer = forkNoiseBuf;

          var tipBP = ctx.createBiquadFilter();
          tipBP.type = 'bandpass';
          tipBP.frequency.setValueAtTime(clamp(safeFreq * 3.2, 900, Math.min(4200, nyquistLimit)), baseTime);
          tipBP.Q.setValueAtTime(2.4, baseTime);

          var tipGain = ctx.createGain();
          tipGain.gain.setValueAtTime(0.0, now);
          tipGain.gain.setValueAtTime(0.0, baseTime);
          tipGain.gain.linearRampToValueAtTime(Math.max(0.0002, 0.020 * Math.pow(actualForce, 1.9)), baseTime + 0.002);
          tipGain.gain.exponentialRampToValueAtTime(0.0002, baseTime + 0.018);
          tipGain.gain.linearRampToValueAtTime(0.0, baseTime + 0.028);

          tipNoise.connect(tipBP);
          tipBP.connect(tipGain);
          tipGain.connect(voiceRoot);
          tipNoise.start(baseTime);
          tipNoise.stop(baseTime + 0.036);
          nodesToStop.push(tipNoise);
          nodesToDisconnect.push(tipNoise, tipBP, tipGain);
        }
      }

      var voiceEndTime = baseTime + maxDuration + 0.14;
      voiceRoot.gain.setTargetAtTime(0.0, voiceEndTime - 0.08, 0.012);
      if (pendingLobeLfo) {
        pendingLobeLfo.stop(voiceEndTime + 0.05);
      }

      var voice = {
        rootGain: voiceRoot,
        nodesToStop: nodesToStop,
        nodesToDisconnect: nodesToDisconnect,
        endTime: voiceEndTime,
        freq: safeFreq,
        timbre: activeTimbre,
        level: 1.0,
        evicting: false,
        cleanupTimer: null,
        cleaned: false
      };

      function cleanupVoice() {
        if (voice.cleaned) {
          return;
        }
        if (self.ctx && self.ctx.state !== 'closed' && self.ctx.currentTime < voice.endTime) {
          var remainingMs = Math.max(40, Math.ceil((voice.endTime - self.ctx.currentTime + 0.15) * 1000));
          voice.cleanupTimer = setTimeout(cleanupVoice, remainingMs);
          return;
        }
        voice.cleaned = true;
        if (voice.cleanupTimer) {
          clearTimeout(voice.cleanupTimer);
          voice.cleanupTimer = null;
        }
        for (var j = 0; j < voice.nodesToDisconnect.length; j++) {
          try {
            voice.nodesToDisconnect[j].disconnect();
          } catch (e) {
            // Node already disconnected
          }
        }
        self.activeVoices.delete(voice);
        self.fadingVoices.delete(voice);
        self.syncPolyphonyHeadroom();
      }

      function fadeOutAndDispose(targetVoice) {
        targetVoice.evicting = true;
        self.fadingVoices.add(targetVoice);
        if (targetVoice.cleanupTimer) {
          clearTimeout(targetVoice.cleanupTimer);
          targetVoice.cleanupTimer = null;
        }
        var evNow = ctx.currentTime;
        var evictStart = evNow + 0.015;
        try {
          scheduleTargetFade(targetVoice.rootGain.gain, 0.0, evictStart, 0.032);
        } catch (e) {
          // Ignore scheduling errors on fading voice
        }
        targetVoice.endTime = evictStart + 0.30;

        function finishEvict() {
          if (self.ctx && self.ctx.state !== 'closed' && self.ctx.currentTime < targetVoice.endTime) {
            var waitMs = Math.max(40, Math.ceil((targetVoice.endTime - self.ctx.currentTime + 0.05) * 1000));
            targetVoice.cleanupTimer = setTimeout(finishEvict, waitMs);
            return;
          }
          for (var m = 0; m < targetVoice.nodesToStop.length; m++) {
            try {
              targetVoice.nodesToStop[m].stop();
            } catch (err) {
              // Already stopped
            }
          }
          targetVoice.cleanup();
        }

        targetVoice.cleanupTimer = setTimeout(finishEvict, 320);
      }

      self.activeVoices.forEach(function (existing) {
        if (existing.evicting || existing.endTime <= baseTime) {
          return;
        }
        var isSameNote = existing.timbre === activeTimbre && Math.abs(existing.freq - safeFreq) < 0.05;
        var newLevel = existing.level * (isSameNote ? RESTRIKE_DAMP : CROSS_STRIKE_DAMP);
        try {
          scheduleTargetFade(existing.rootGain.gain, newLevel, baseTime, 0.015);
          if (existing.endTime - 0.08 > baseTime + 0.05) {
            existing.rootGain.gain.setTargetAtTime(0.0, existing.endTime - 0.08, 0.012);
          }
          existing.level = newLevel;
        } catch (e) {
          // Ignore scheduling errors on fading voice
        }
      });

      while (self.activeVoices.size >= MAX_ACTIVE_VOICES) {
        var oldest = self.activeVoices.values().next().value;
        if (!oldest) {
          break;
        }
        self.activeVoices.delete(oldest);
        fadeOutAndDispose(oldest);
      }

      voice.cleanup = cleanupVoice;
      voice.cleanupTimer = setTimeout(cleanupVoice, Math.ceil((voiceEndTime - now + 0.15) * 1000));
      self.activeVoices.add(voice);
      self.syncPolyphonyHeadroom();

      return {
        actualForce: actualForce,
        beatHz: actualBeatHz
      };
    });
  };

  MeditationAudioEngine.prototype.startSustain = function (freq) {
    var safeFreq = clamp(Number(freq) || 432, 20, 20000);
    this.sustainFreq = safeFreq;
    var self = this;
    var targetTimbre = this.timbre;
    var nextFadeDuration = targetTimbre === 'fork' ? 1.15 : (targetTimbre === 'bowl' ? 1.85 : 1.35);
    var riseTau = targetTimbre === 'bowl' ? 0.55 : (nextFadeDuration / 3.5);

    if (this.sustainSession) {
      this.stopSustain(0.65);
    }

    var requestId = ++this.sustainRequestId;
    this.sustainPending = true;

    return this.ensureContext().then(function (ctx) {
      if (requestId !== self.sustainRequestId) {
        return;
      }
      self.ensureWetBus(targetTimbre);
      if (targetTimbre === 'bowl') {
        self.ensureFrictionBuffer();
      }
      var now = ctx.currentTime;
      var baseLat = (typeof ctx.baseLatency === 'number' && Number.isFinite(ctx.baseLatency)) ? ctx.baseLatency : 0;
      var sustainLookahead = clamp(baseLat + 0.036, 0.042, 0.095);
      var startAt = now + sustainLookahead;

      if (self.fadingSustains.size > 0) {
        var prevFading = Array.from(self.fadingSustains);
        for (var fi = 0; fi < prevFading.length; fi++) {
          if (prevFading[fi] && typeof prevFading[fi].forceStop === 'function') {
            prevFading[fi].forceStop(0.55, { complementTau: riseTau, at: startAt });
          }
        }
      }

      if (self.activeVoices.size > 0) {
        var ringingVoices = Array.from(self.activeVoices);
        for (var vi = 0; vi < ringingVoices.length; vi++) {
          (function (rv) {
            self.activeVoices.delete(rv);
            rv.evicting = true;
            self.fadingVoices.add(rv);
            if (rv.cleanupTimer) {
              clearTimeout(rv.cleanupTimer);
              rv.cleanupTimer = null;
            }
            var handoffTau = Math.max(0.035, riseTau);
            try {
              scheduleTargetFade(rv.rootGain.gain, 0.0, startAt, handoffTau);
            } catch (e) {
              // Ignore scheduling errors
            }
            rv.endTime = startAt + Math.min(12.0, 9.0 * handoffTau) + 0.04;
            function finishHandOff() {
              if (self.ctx && self.ctx.state !== 'closed' && self.ctx.currentTime < rv.endTime) {
                var wMs = Math.max(40, Math.ceil((rv.endTime - self.ctx.currentTime + 0.05) * 1000));
                rv.cleanupTimer = setTimeout(finishHandOff, wMs);
                return;
              }
              for (var ns = 0; ns < rv.nodesToStop.length; ns++) {
                try {
                  rv.nodesToStop[ns].stop();
                } catch (err) {
                  // Already stopped
                }
              }
              if (typeof rv.cleanup === 'function') {
                rv.cleanup();
              }
            }
            rv.cleanupTimer = setTimeout(finishHandOff, Math.ceil((rv.endTime - now + 0.05) * 1000));
          })(ringingVoices[vi]);
        }
      }

      var nyquistLimit = ctx.sampleRate * 0.45;
      var timbre = targetTimbre;
      var bodyShift = self.getBodySize(timbre);
      var sizeMix = computeEffectiveSizeMix(safeFreq, bodyShift);
      var pressure = self.strikeForce;
      var beatHz = computeActiveBeatHz(self, safeFreq, timbre, bodyShift);
      var beatDepth = self.beatDepth;
      var beatActive = beatHz > BEAT_RATE_EPS && beatDepth > BEAT_DEPTH_EPS;
      var orbitMult = Math.pow(0.82, bodyShift);
      var bowlLfoCfg = self.sustainLfo.bowl;

      var sessionGain = pinStereoNode(ctx.createGain());
      sessionGain.gain.setValueAtTime(0.0, now);
      sessionGain.gain.setValueAtTime(0.0, startAt);
      sessionGain.gain.setTargetAtTime(1.0, startAt, riseTau);

      var breathGain = pinStereoNode(ctx.createGain());
      breathGain.gain.setValueAtTime(1.0, now);

      var lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(
        timbre === 'fork'
          ? 0.10
          : (timbre === 'bowl' ? DEFAULT_SUSTAIN_LFO.bowl.bodyRate * orbitMult * bowlLfoCfg.bodyRateMult : 0.13),
        startAt
      );

      var lfoDepth = ctx.createGain();
      lfoDepth.gain.setValueAtTime(
        timbre === 'fork' ? 0.042 : (timbre === 'bowl' ? bowlLfoCfg.bodyDepth : 0.050),
        startAt
      );

      lfo.connect(lfoDepth);
      lfoDepth.connect(breathGain.gain);
      lfo.start(startAt);

      var oscillators = [];
      var lfos = [lfo];
      var orbitLfos = timbre === 'bowl' ? [lfo] : null;
      var overtoneOrbitLfo = null;
      var nodes = [sessionGain, breathGain, lfo, lfoDepth];

      var overtoneBus = null;
      var overtoneBloomGain = null;
      var orbitDepthGain = null;
      var overtoneOrbitDepthGain = null;
      var overtoneLfoDepth = null;
      var bodyEQ = null;
      var harshDip = null;
      var warmLP = null;
      var frictionSrc = null;
      var frictionContactLP = null;
      var frictionContactBP = null;
      var bowlResF0a = null;
      var bowlResF0b = null;
      var bowlResM30a = null;
      var bowlResM30b = null;
      var bowlResM30Gain = null;
      var frictionLevelGain = null;

      connectVoiceToBuses(self, ctx, sessionGain, timbre, nodes);

      function addSustainOsc(targetNode, opts) {
        var isBeatTwin = Boolean(opts.isBeatTwin);
        var isBeatMain = Boolean(opts.isBeatMain);
        var beatMode = opts.beatMode || null;
        var ratio = opts.ratioFn ? opts.ratioFn(sizeMix) : opts.ratio;
        var baseAmp = opts.ampFn ? opts.ampFn(safeFreq, sizeMix, pressure, bodyShift) : opts.amp;
        var beatSpec = beatMode ? resolveOvertoneBeatSpec(self, timbre, beatMode, sizeMix) : null;
        var modeBeatHz = (isBeatTwin && beatSpec)
          ? computeOvertoneBeatHz(beatHz, beatSpec.scale, beatSpec.maxHz)
          : 0;
        var rawTarget = safeFreq * ratio + modeBeatHz;
        var targetFreq = clamp(rawTarget, 20, nyquistLimit);
        var initialAmp = 0;
        if (rawTarget > 20 && rawTarget < nyquistLimit) {
          if (beatSpec) {
            var pairGains = computeBeatPairGains(baseAmp, beatDepth, beatSpec.depthWeight, beatSpec.maxRatio, beatActive);
            initialAmp = isBeatTwin ? pairGains.twin : pairGains.main;
          } else {
            initialAmp = baseAmp;
          }
        }

        var mainFreq = Math.fround(clamp(safeFreq * ratio, 20, nyquistLimit));
        var targetCycles = isBeatTwin
          ? self.getPhaseReference(targetFreq, startAt, mainFreq)
          : self.getPhaseReference(targetFreq, startAt);
        var minMargin = Math.min(Math.max(0.020, baseLat + 0.008), Math.max(0.004, startAt - now - 1 / Math.max(20, targetFreq) - 0.001));
        var rawOscStart = phaseLockedStart(startAt, targetFreq, targetCycles, now + minMargin);
        var needsSoftStart = rawOscStart > startAt || (1 / Math.max(20, targetFreq)) > (startAt - now - 0.003);
        var oscStart = needsSoftStart ? startAt : Math.min(startAt, rawOscStart);

        var osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(targetFreq, now);

        var oscGain = ctx.createGain();
        if (needsSoftStart) {
          oscGain.gain.setValueAtTime(0.0, now);
          oscGain.gain.setValueAtTime(0.0, startAt);
          oscGain.gain.linearRampToValueAtTime(initialAmp, startAt + 0.004);
        } else {
          oscGain.gain.setValueAtTime(initialAmp, startAt);
        }

        var panVal = opts.pan || 0;
        if (panVal !== 0) {
          var panner = createStereoPanner(ctx, panVal);
          osc.connect(oscGain);
          oscGain.connect(panner);
          panner.connect(targetNode);
          nodes.push(panner);
        } else {
          osc.connect(oscGain);
          oscGain.connect(targetNode);
        }
        osc.start(oscStart);

        oscillators.push({
          osc: osc,
          gain: oscGain,
          ratio: ratio,
          ratioFn: opts.ratioFn || null,
          baseAmp: baseAmp,
          ampFn: opts.ampFn || null,
          beatMode: beatMode,
          isBeatMain: isBeatMain,
          isBeatTwin: isBeatTwin,
          seg: {
            t: oscStart,
            p: 0,
            from: Math.fround(targetFreq),
            to: Math.fround(targetFreq),
            tau: 0
          }
        });
        nodes.push(osc, oscGain);
      }

      function addSustainBeatPair(targetNode, beatMode, opts) {
        addSustainOsc(targetNode, {
          ratio: opts.ratio,
          ratioFn: opts.ratioFn || null,
          amp: opts.amp,
          ampFn: opts.ampFn || null,
          beatMode: beatMode,
          isBeatMain: true,
          pan: opts.pan || 0
        });
        addSustainOsc(targetNode, {
          ratio: opts.ratio,
          ratioFn: opts.ratioFn || null,
          amp: opts.amp,
          ampFn: opts.ampFn || null,
          beatMode: beatMode,
          isBeatTwin: true,
          pan: opts.pan || 0
        });
      }

      if (timbre === 'fork') {
        bodyEQ = ctx.createBiquadFilter();
        bodyEQ.type = 'peaking';
        bodyEQ.frequency.setValueAtTime(clamp(safeFreq, 40, nyquistLimit * 0.85), startAt);
        bodyEQ.Q.setValueAtTime(4.2 + 1.0 * bodyShift, startAt);
        bodyEQ.gain.setValueAtTime(2.2 + 0.8 * bodyShift, startAt);

        warmLP = ctx.createBiquadFilter();
        warmLP.type = 'lowpass';
        warmLP.frequency.setValueAtTime(clamp(safeFreq * 4.5 + 1200, 2200, Math.min(6800, nyquistLimit)), startAt);
        warmLP.Q.setValueAtTime(0.55, startAt);

        breathGain.connect(bodyEQ);
        bodyEQ.connect(warmLP);
        warmLP.connect(sessionGain);
        nodes.push(bodyEQ, warmLP);

        var forkOut = breathGain;
        if (typeof ctx.createStereoPanner === 'function') {
          var sustainLobePanner = ctx.createStereoPanner();
          sustainLobePanner.channelCount = 2;
          sustainLobePanner.channelCountMode = 'explicit';
          sustainLobePanner.channelInterpretation = 'speakers';
          sustainLobePanner.pan.setValueAtTime(0, startAt);

          var sustainLobeLfo = ctx.createOscillator();
          sustainLobeLfo.type = 'sine';
          sustainLobeLfo.frequency.setValueAtTime(0.09, startAt);

          var sustainLobeDepth = ctx.createGain();
          sustainLobeDepth.gain.setValueAtTime(0.03, startAt);

          sustainLobeLfo.connect(sustainLobeDepth);
          sustainLobeDepth.connect(sustainLobePanner.pan);
          sustainLobePanner.connect(breathGain);
          sustainLobeLfo.start(startAt);

          lfos.push(sustainLobeLfo);
          nodes.push(sustainLobePanner, sustainLobeLfo, sustainLobeDepth);
          forkOut = sustainLobePanner;
        }

        addSustainBeatPair(forkOut, 'f1', { ratio: 1.0, amp: 0.37, pan: 0 });
        addSustainBeatPair(forkOut, 'f2', {
          ratio: 2.0,
          ampFn: function (f, sm, p, b) {
            return lerp(0.048, 0.014, sm) * Math.pow(2.0, b || 0);
          },
          pan: -0.02
        });
        addSustainBeatPair(forkOut, 'clang', {
          ratio: 6.18,
          ampFn: function (f, sm, p, b) {
            return 0.0035 * airRolloff(f * 6.18) * Math.pow(0.55, b || 0);
          },
          pan: 0.04
        });
      } else if (timbre === 'bowl') {
        // Specialized continuous rim-rubbing Tibetan / Himalayan singing bowl
        orbitDepthGain = lfoDepth;

        // Staged stick-slip bloom: upper harmonics rise gently after (2,0) catches
        overtoneBus = ctx.createGain();
        overtoneBus.gain.setValueAtTime(1.0, now);

        overtoneBloomGain = ctx.createGain();
        overtoneBloomGain.gain.setValueAtTime(0.0, now);
        overtoneBloomGain.gain.setValueAtTime(0.0, startAt);
        overtoneBloomGain.gain.setTargetAtTime(1.0, startAt + 0.22, 0.82);

        var bowlOvertoneLfo = ctx.createOscillator();
        bowlOvertoneLfo.type = 'sine';
        bowlOvertoneLfo.frequency.setValueAtTime(
          DEFAULT_SUSTAIN_LFO.bowl.overtoneRate * orbitMult * bowlLfoCfg.overtoneRateMult,
          startAt
        );
        overtoneOrbitLfo = bowlOvertoneLfo;

        overtoneOrbitDepthGain = ctx.createGain();
        overtoneOrbitDepthGain.gain.setValueAtTime(bowlLfoCfg.overtoneDepth, startAt);

        bowlOvertoneLfo.connect(overtoneOrbitDepthGain);
        overtoneOrbitDepthGain.connect(overtoneBus.gain);
        bowlOvertoneLfo.start(startAt);
        lfos.push(bowlOvertoneLfo);
        nodes.push(overtoneBus, overtoneBloomGain, bowlOvertoneLfo, overtoneOrbitDepthGain);

        // Rotating quadrupole stereo field matching human mallet circling (~0.265 Hz * orbitMult)
        var bodyTarget = breathGain;
        var overtoneTarget = overtoneBus;
        if (typeof ctx.createStereoPanner === 'function') {
          var bodyPanner = ctx.createStereoPanner();
          bodyPanner.channelCount = 2;
          bodyPanner.channelCountMode = 'explicit';
          bodyPanner.channelInterpretation = 'speakers';
          bodyPanner.pan.setValueAtTime(0, startAt);
          var bodyPanLfo = ctx.createOscillator();
          bodyPanLfo.type = 'sine';
          bodyPanLfo.frequency.setValueAtTime(
            DEFAULT_SUSTAIN_LFO.bowl.bodyRate * orbitMult * bowlLfoCfg.bodyRateMult,
            startAt
          );
          var bodyPanDepth = ctx.createGain();
          bodyPanDepth.gain.setValueAtTime(0.02, startAt);
          bodyPanLfo.connect(bodyPanDepth);
          bodyPanDepth.connect(bodyPanner.pan);
          bodyPanner.connect(breathGain);
          bodyPanLfo.start(startAt);
          lfos.push(bodyPanLfo);
          orbitLfos.push(bodyPanLfo);
          nodes.push(bodyPanner, bodyPanLfo, bodyPanDepth);
          bodyTarget = bodyPanner;

          var otPanner = ctx.createStereoPanner();
          otPanner.channelCount = 2;
          otPanner.channelCountMode = 'explicit';
          otPanner.channelInterpretation = 'speakers';
          otPanner.pan.setValueAtTime(0, startAt);
          var otPanLfo = ctx.createOscillator();
          otPanLfo.type = 'sine';
          otPanLfo.frequency.setValueAtTime(
            DEFAULT_SUSTAIN_LFO.bowl.bodyRate * orbitMult * bowlLfoCfg.bodyRateMult,
            startAt
          );
          var otPanDepth = ctx.createGain();
          otPanDepth.gain.setValueAtTime(0.04, startAt);
          otPanLfo.connect(otPanDepth);
          otPanDepth.connect(otPanner.pan);
          otPanner.connect(overtoneBus);
          otPanLfo.start(startAt);
          lfos.push(otPanLfo);
          orbitLfos.push(otPanLfo);
          nodes.push(otPanner, otPanLfo, otPanDepth);
          overtoneTarget = otPanner;
        }
        // Vessel body resonator conditioning chain (0 deg phase shift at f0 + ear-glare taming)
        var bowlToneBus = pinStereoNode(ctx.createGain());
        bowlToneBus.gain.setValueAtTime(1.0, now);

        bodyEQ = ctx.createBiquadFilter();
        bodyEQ.type = 'peaking';
        bodyEQ.frequency.setValueAtTime(clamp(safeFreq, 40, nyquistLimit * 0.85), startAt);
        bodyEQ.Q.setValueAtTime(3.2 + 1.0 * bodyShift, startAt);
        bodyEQ.gain.setValueAtTime(3.2 + 1.4 * bodyShift, startAt);

        harshDip = ctx.createBiquadFilter();
        harshDip.type = 'peaking';
        harshDip.frequency.setValueAtTime(clamp(Math.max(safeFreq * 3.8, 2300), 2300, 3200), startAt);
        harshDip.Q.setValueAtTime(0.85, startAt);
        harshDip.gain.setValueAtTime(-4.5, startAt);

        warmLP = ctx.createBiquadFilter();
        warmLP.type = 'lowpass';
        warmLP.frequency.setValueAtTime(
          clamp((safeFreq * 3.8 + 850) * Math.pow(0.86, bodyShift), 1450, Math.min(4200, nyquistLimit)),
          startAt
        );
        warmLP.Q.setValueAtTime(0.55, startAt);

        breathGain.connect(bowlToneBus);
        overtoneBus.connect(overtoneBloomGain);
        overtoneBloomGain.connect(bowlToneBus);
        bowlToneBus.connect(bodyEQ);
        bodyEQ.connect(harshDip);
        harshDip.connect(warmLP);
        warmLP.connect(sessionGain);
        nodes.push(bowlToneBus, bodyEQ, harshDip, warmLP);

        // Subtle hollow vessel sub-cavity warmth (0.500x)
        addSustainOsc(bodyTarget, {
          ratio: 0.5,
          ampFn: function (f, sm, p, b) {
            return 0.036 * computeCavityWeight(f, b);
          }
        });

        // (2,0) fundamental doublet
        addSustainBeatPair(bodyTarget, 'b20', { ratio: 1.0, amp: 0.34, pan: 0 });

        // Stick-slip harmonic 2.000x doublet
        addSustainBeatPair(overtoneTarget, 'b2f', {
          ratio: 2.0,
          ampFn: function (f, sm, p, b) {
            return lerp(0.078, 0.036, sm) * (0.35 + 0.85 * Math.pow(p, 1.3)) * sustainWarmthRolloff(f * 2.0) * Math.pow(1.45, b || 0);
          },
          pan: -0.02
        });

        // (3,0) warm singing rim overtone doublet
        addSustainBeatPair(overtoneTarget, 'b30', {
          ratioFn: function (sm) { return lerp(2.98, 2.88, sm); },
          ampFn: function (f, sm, p, b) {
            var r = lerp(2.98, 2.88, sm);
            return lerp(0.115, 0.095, sm) * (0.20 + 0.98 * Math.pow(p, 1.6)) * sustainWarmthRolloff(f * r) * Math.pow(0.76, b || 0);
          },
          pan: 0
        });

        // Stick-slip intermodulation sum-tone (~3.95x)
        addSustainOsc(overtoneTarget, {
          ratio: 3.95,
          ampFn: function (f, sm, p, b) {
            return 0.009 * Math.pow(p, 1.85) * sustainWarmthRolloff(f * 3.95) * Math.pow(0.76, b || 0);
          },
          pan: 0.04
        });

        // (4,0) gentle upper singing harmonic doublet
        addSustainBeatPair(overtoneTarget, 'b40', {
          ratioFn: function (sm) { return lerp(5.82, 5.52, sm); },
          ampFn: function (f, sm, p, b) {
            var r = lerp(5.82, 5.52, sm);
            return lerp(0.042, 0.036, sm) * Math.pow(p, 1.75) * sustainWarmthRolloff(f * r) * Math.pow(0.76, b || 0);
          },
          pan: 0.05
        });

        // (5,0) airy rim sparkle doublet
        addSustainBeatPair(overtoneTarget, 'b50', {
          ratioFn: function (sm) { return lerp(9.15, 8.62, sm); },
          ampFn: function (f, sm, p, b) {
            var r = lerp(9.15, 8.62, sm);
            return 0.009 * Math.pow(p, 2.0) * sustainWarmthRolloff(f * r) * airRolloff(f * r) * Math.pow(0.76, b || 0);
          },
          pan: -0.06
        });

        // Physical rim-rubbing friction coupled through cascaded high-Q vessel modal resonators
        var bowlFrictionBuf = self.ensureFrictionBuffer();
        if (bowlFrictionBuf) {
          frictionSrc = ctx.createBufferSource();
          frictionSrc.buffer = bowlFrictionBuf;
          frictionSrc.loop = true;

          var frictionOrbitGain = ctx.createGain();
          frictionOrbitGain.gain.setValueAtTime(1.0, startAt);

          var frictionOrbitLfo = ctx.createOscillator();
          frictionOrbitLfo.type = 'sine';
          frictionOrbitLfo.frequency.setValueAtTime(
            DEFAULT_SUSTAIN_LFO.bowl.bodyRate * orbitMult * bowlLfoCfg.bodyRateMult,
            startAt
          );

          var frictionOrbitDepth = ctx.createGain();
          frictionOrbitDepth.gain.setValueAtTime(0.34, startAt);

          frictionOrbitLfo.connect(frictionOrbitDepth);
          frictionOrbitDepth.connect(frictionOrbitGain.gain);
          frictionOrbitLfo.start(startAt);

          frictionLevelGain = ctx.createGain();
          frictionLevelGain.gain.setValueAtTime(0.0, now);
          frictionLevelGain.gain.setValueAtTime(0.0, startAt);
          frictionLevelGain.gain.setTargetAtTime(0.55 + 0.65 * Math.pow(pressure, 1.35), startAt, 0.40);

          frictionSrc.connect(frictionOrbitGain);
          frictionOrbitGain.connect(frictionLevelGain);

          // Branch A: warm suede/wood rim contact whisper (no harsh broadband hiss)
          frictionContactLP = ctx.createBiquadFilter();
          frictionContactLP.type = 'lowpass';
          frictionContactLP.frequency.setValueAtTime(clamp(safeFreq * 1.8 + 380, 580, 1150), startAt);
          frictionContactLP.Q.setValueAtTime(0.6, startAt);

          frictionContactBP = ctx.createBiquadFilter();
          frictionContactBP.type = 'bandpass';
          frictionContactBP.frequency.setValueAtTime(clamp(safeFreq * 1.15 + 140, 220, 760), startAt);
          frictionContactBP.Q.setValueAtTime(1.0, startAt);

          var frictionContactGain = ctx.createGain();
          frictionContactGain.gain.setValueAtTime(0.085, startAt);

          frictionLevelGain.connect(frictionContactLP);
          frictionContactLP.connect(frictionContactBP);
          frictionContactBP.connect(frictionContactGain);
          frictionContactGain.connect(sessionGain);

          // Branch B: cascaded 4-pole high-Q vessel fundamental resonator (f0)
          var f0ResInitFreq = clamp(safeFreq, 40, nyquistLimit * 0.85);
          var f0ResInitQ = 20 + 6 * bodyShift;
          bowlResF0a = ctx.createBiquadFilter();
          bowlResF0a.type = 'bandpass';
          bowlResF0a.frequency.setValueAtTime(f0ResInitFreq, startAt);
          bowlResF0a.Q.setValueAtTime(f0ResInitQ, startAt);

          bowlResF0b = ctx.createBiquadFilter();
          bowlResF0b.type = 'bandpass';
          bowlResF0b.frequency.setValueAtTime(f0ResInitFreq, startAt);
          bowlResF0b.Q.setValueAtTime(f0ResInitQ, startAt);

          var bowlResF0Gain = ctx.createGain();
          bowlResF0Gain.gain.setValueAtTime(1.65, startAt);

          frictionLevelGain.connect(bowlResF0a);
          bowlResF0a.connect(bowlResF0b);
          bowlResF0b.connect(bowlResF0Gain);
          bowlResF0Gain.connect(sessionGain);

          // Branch C: cascaded 4-pole high-Q vessel singing rim resonator (3,0)
          var m30InitFreq = clamp(safeFreq * lerp(2.98, 2.88, sizeMix), 80, Math.min(2600, nyquistLimit * 0.85));
          var m30InitQ = 18 + 5 * bodyShift;
          bowlResM30a = ctx.createBiquadFilter();
          bowlResM30a.type = 'bandpass';
          bowlResM30a.frequency.setValueAtTime(m30InitFreq, startAt);
          bowlResM30a.Q.setValueAtTime(m30InitQ, startAt);

          bowlResM30b = ctx.createBiquadFilter();
          bowlResM30b.type = 'bandpass';
          bowlResM30b.frequency.setValueAtTime(m30InitFreq, startAt);
          bowlResM30b.Q.setValueAtTime(m30InitQ, startAt);

          bowlResM30Gain = ctx.createGain();
          bowlResM30Gain.gain.setValueAtTime(0.95 * sustainWarmthRolloff(m30InitFreq), startAt);

          frictionLevelGain.connect(bowlResM30a);
          bowlResM30a.connect(bowlResM30b);
          bowlResM30b.connect(bowlResM30Gain);
          bowlResM30Gain.connect(sessionGain);

          frictionSrc.start(startAt);

          lfos.push(frictionOrbitLfo);
          orbitLfos.push(frictionOrbitLfo);
          nodes.push(
            frictionSrc, frictionOrbitGain, frictionOrbitLfo, frictionOrbitDepth, frictionLevelGain,
            frictionContactLP, frictionContactBP, frictionContactGain,
            bowlResF0a, bowlResF0b, bowlResF0Gain,
            bowlResM30a, bowlResM30b, bowlResM30Gain
          );
        }
      } else {
        // Singing cast bronze bell sustain with core Q-factor body conditioning
        bodyEQ = ctx.createBiquadFilter();
        bodyEQ.type = 'peaking';
        bodyEQ.frequency.setValueAtTime(clamp(safeFreq, 40, nyquistLimit * 0.85), startAt);
        bodyEQ.Q.setValueAtTime(2.6 + 0.8 * bodyShift, startAt);
        bodyEQ.gain.setValueAtTime(2.4 + 1.4 * bodyShift, startAt);

        warmLP = ctx.createBiquadFilter();
        warmLP.type = 'lowpass';
        warmLP.frequency.setValueAtTime(
          clamp((safeFreq * 5.2 + 1200) * Math.pow(0.86, bodyShift), 2200, Math.min(5600, nyquistLimit)),
          startAt
        );
        warmLP.Q.setValueAtTime(0.55, startAt);

        breathGain.connect(bodyEQ);
        bodyEQ.connect(warmLP);
        warmLP.connect(sessionGain);
        nodes.push(bodyEQ, warmLP);

        overtoneBus = ctx.createGain();
        overtoneBus.gain.setValueAtTime(1.0, now);

        var overtoneLfo = ctx.createOscillator();
        overtoneLfo.type = 'sine';
        overtoneLfo.frequency.setValueAtTime(0.21, startAt);

        overtoneLfoDepth = ctx.createGain();
        overtoneLfoDepth.gain.setValueAtTime(0.18, startAt);

        overtoneLfo.connect(overtoneLfoDepth);
        overtoneLfoDepth.connect(overtoneBus.gain);
        overtoneBus.connect(breathGain);
        overtoneLfo.start(startAt);

        // Second asynchronous shimmer bus so mid & upper bronze choirs breathe independently
        var midOvertoneBus = ctx.createGain();
        midOvertoneBus.gain.setValueAtTime(1.0, now);

        var midOvertoneLfo = ctx.createOscillator();
        midOvertoneLfo.type = 'sine';
        midOvertoneLfo.frequency.setValueAtTime(0.145, startAt);

        var midOvertoneLfoDepth = ctx.createGain();
        midOvertoneLfoDepth.gain.setValueAtTime(0.14, startAt);

        midOvertoneLfo.connect(midOvertoneLfoDepth);
        midOvertoneLfoDepth.connect(midOvertoneBus.gain);
        midOvertoneBus.connect(overtoneBus);
        midOvertoneLfo.start(startAt);

        lfos.push(overtoneLfo, midOvertoneLfo);
        nodes.push(overtoneBus, overtoneLfo, overtoneLfoDepth, midOvertoneBus, midOvertoneLfo, midOvertoneLfoDepth);

        // Cavity warmth (0.500x) doublet
        addSustainBeatPair(breathGain, 'cav', {
          ratio: 0.5,
          ampFn: function (f, sm, p, b) {
            return 0.055 * computeCavityWeight(f, b);
          },
          pan: 0
        });

        // Fundamental (0,2) doublet
        addSustainBeatPair(breathGain, 'm0', { ratio: 1.0, amp: 0.34, pan: 0 });

        // m_a (1,1) warm lower-mid axial mode doublet
        addSustainBeatPair(midOvertoneBus, 'm_a', {
          ratioFn: function (sm) {
            return lerp(1.48, 1.54, sm);
          },
          ampFn: function (f, sm, p, b) {
            var r = lerp(1.48, 1.54, sm);
            return lerp(0.048, 0.030, sm) * sustainWarmthRolloff(f * r) * Math.pow(1.25, b || 0);
          },
          pan: -0.03
        });

        // m_b shoulder prime/octave mode doublet
        addSustainBeatPair(midOvertoneBus, 'm_b', {
          ratioFn: function (sm) {
            return lerp(1.985, 2.025, sm);
          },
          ampFn: function (f, sm, p, b) {
            var r = lerp(1.985, 2.025, sm);
            return lerp(0.052, 0.034, sm) * sustainWarmthRolloff(f * r);
          },
          pan: 0.03
        });

        // m1 (0,3) bronze singing overtone doublet
        addSustainBeatPair(overtoneBus, 'm1', {
          ratioFn: function (sm) {
            return lerp(2.635, 2.865, sm);
          },
          ampFn: function (f, sm, p, b) {
            return lerp(0.11, 0.14, sm) * airRolloff(f * lerp(2.635, 2.865, sm)) * Math.pow(0.82, b || 0);
          },
          pan: -0.03
        });

        // m2 (1,2) doublet
        addSustainBeatPair(midOvertoneBus, 'm2', {
          ratioFn: function (sm) {
            return lerp(2.938, 3.04, sm);
          },
          ampFn: function (f, sm, p, b) {
            return lerp(0.068, 0.032, sm) * airRolloff(f * lerp(2.938, 3.04, sm)) * Math.pow(1.35, b || 0);
          },
          pan: -0.02
        });

        // m3 (1,3) mid-barrel resonance doublet
        addSustainBeatPair(midOvertoneBus, 'm3', {
          ratio: 3.542,
          ampFn: function (f, sm, p, b) {
            return lerp(0.046, 0.026, sm) * sustainWarmthRolloff(f * 3.542) * Math.pow(1.25, b || 0);
          },
          pan: 0.04
        });

        // m_c1 (1,4) inharmonic cluster doublet
        addSustainBeatPair(overtoneBus, 'm_c1', {
          ratioFn: function (sm) {
            return lerp(4.06, 4.14, sm);
          },
          ampFn: function (f, sm, p, b) {
            var r = lerp(4.06, 4.14, sm);
            return 0.028 * sustainWarmthRolloff(f * r) * airRolloff(f * r);
          },
          pan: 0.05
        });

        // m4 (0,4) doublet
        addSustainBeatPair(overtoneBus, 'm4', {
          ratioFn: function (sm) {
            return lerp(4.32, 4.41, sm);
          },
          ampFn: function (f, sm, p, b) {
            var r = lerp(4.32, 4.41, sm);
            return lerp(0.054, 0.030, sm) * sustainWarmthRolloff(f * r) * airRolloff(f * r) * Math.pow(1.35, b || 0);
          },
          pan: 0.04
        });

        // m5 (0,5) shimmer doublet
        addSustainBeatPair(overtoneBus, 'm5', {
          ratioFn: function (sm) {
            return lerp(5.385, 5.445, sm);
          },
          ampFn: function (f, sm, p, b) {
            var r = lerp(5.385, 5.445, sm);
            return 0.036 * sustainWarmthRolloff(f * r) * airRolloff(f * r) * Math.pow(0.82, b || 0);
          },
          pan: -0.06
        });
      }

      self.sustainSession = {
        timbre: timbre,
        sessionGain: sessionGain,
        overtoneBus: overtoneBus,
        overtoneBloomGain: overtoneBloomGain,
        orbitDepthGain: orbitDepthGain,
        overtoneOrbitDepthGain: overtoneOrbitDepthGain,
        overtoneLfoDepth: overtoneLfoDepth,
        orbitLfos: orbitLfos,
        overtoneOrbitLfo: overtoneOrbitLfo,
        bodyEQ: bodyEQ,
        harshDip: harshDip,
        warmLP: warmLP,
        frictionSrc: frictionSrc,
        frictionContactLP: frictionContactLP,
        frictionContactBP: frictionContactBP,
        bowlResF0a: bowlResF0a,
        bowlResF0b: bowlResF0b,
        bowlResM30a: bowlResM30a,
        bowlResM30b: bowlResM30b,
        bowlResM30Gain: bowlResM30Gain,
        frictionLevelGain: frictionLevelGain,
        lfos: lfos,
        oscillators: oscillators,
        nodes: nodes,
        stopping: false
      };
      self.sustainPending = false;
      self.syncPolyphonyHeadroom();
    }, function (err) {
      if (requestId === self.sustainRequestId) {
        self.sustainPending = false;
      }
      return Promise.reject(err);
    });
  };

  MeditationAudioEngine.prototype.updateSustainFreq = function (freq) {
    var safeFreq = clamp(Number(freq) || 432, 20, 20000);
    this.sustainFreq = safeFreq;

    updateLiveSustain(this, 0.04, {
      updateBodyTone: true,
      updateBowlFrictionFreq: true,
      frictionFreqTimeConst: 0.05
    });
  };

  MeditationAudioEngine.prototype.stopSustain = function (fadeSeconds) {
    this.sustainRequestId += 1;
    this.sustainPending = false;
    var session = this.sustainSession;
    if (!session || !this.ctx) {
      this.sustainSession = null;
      return;
    }
    this.sustainSession = null;
    session.stopping = true;
    session.cleaned = false;
    session.cleanupTimer = null;

    var self = this;
    var ctx = this.ctx;
    var isNaturalRelease = typeof fadeSeconds !== 'number';
    var bodyTauMult = computeBodyTauMult(this.getBodySize(session.timbre));
    var stopT60 = this.decaySeconds * computeFreqDecayMult(this.sustainFreq, session.timbre) * bodyTauMult;
    var stageK = TWO_STAGE_DECAY_K[session.timbre] || 1.35;
    var settleSec = stopT60 * TWO_STAGE_SETTLE_FRAC;
    var tau2 = (stopT60 * (1 + (stageK - 1) * TWO_STAGE_SETTLE_FRAC)) / LN_1000;
    var tau1 = tau2 / stageK;
    var closeTau = Math.min(0.14, Math.max(0.035, tau2 * 0.35));
    var closeSpan = Math.min(1.1, Math.max(0.45, closeTau * 7.5));
    var now = ctx.currentTime;
    var stopStart = now + 0.015;
    var explicitFade = isNaturalRelease ? null : computeExplicitFadeTiming(fadeSeconds);
    var fadeTau = isNaturalRelease ? tau2 : explicitFade.tau;
    var fadeSpan = isNaturalRelease ? (stopT60 + closeSpan) : explicitFade.span;

    if (session.overtoneBloomGain) {
      try {
        session.overtoneBloomGain.gain.cancelScheduledValues(stopStart);
      } catch (e) {
        // Ignore
      }
    }

    if (session.frictionLevelGain) {
      try {
        scheduleTargetFade(session.frictionLevelGain.gain, 0.0, stopStart, isNaturalRelease ? 0.055 : Math.min(0.12, fadeTau));
      } catch (e) {
        // Ignore
      }
    }

    var otModDepth = session.overtoneOrbitDepthGain || session.overtoneLfoDepth;

    if (isNaturalRelease && session.overtoneBus) {
      try {
        var otTau = tau2 * (session.timbre === 'bowl' ? 0.34 : (session.timbre === 'bell' ? 0.36 : 0.30));
        scheduleTargetFade(session.overtoneBus.gain, 0.0, stopStart, otTau);
        if (otModDepth) {
          scheduleTargetFade(otModDepth.gain, 0.0, stopStart, otTau);
        }
      } catch (e) {
        // Ignore
      }
    }

    try {
      if (isNaturalRelease) {
        scheduleTargetFade(session.sessionGain.gain, 0.0, stopStart, tau1);
        session.sessionGain.gain.setTargetAtTime(0.0, stopStart + settleSec, tau2);
        session.sessionGain.gain.setTargetAtTime(0.0, stopStart + stopT60, closeTau);
        fadeSpan = stopT60 + closeSpan;
      } else {
        scheduleTargetFade(session.sessionGain.gain, 0.0, stopStart, fadeTau);
        session.sessionGain.gain.setTargetAtTime(0.0, stopStart + explicitFade.fadeSec, explicitFade.closeTau);
      }
    } catch (e) {
      // Ignore scheduling errors on closed context
    }

    session.endTime = stopStart + fadeSpan + 0.06;

    function finishSustainStop() {
      if (session.cleaned) {
        return;
      }
      if (ctx.state !== 'closed' && ctx.currentTime < session.endTime) {
        var waitMs = Math.max(40, Math.ceil((session.endTime - ctx.currentTime + 0.05) * 1000));
        session.cleanupTimer = setTimeout(finishSustainStop, waitMs);
        return;
      }
      session.cleaned = true;
      if (session.cleanupTimer) {
        clearTimeout(session.cleanupTimer);
        session.cleanupTimer = null;
      }
      self.fadingSustains.delete(session);
      for (var i = 0; i < session.oscillators.length; i++) {
        try {
          session.oscillators[i].osc.stop();
        } catch (e) {
          // Already stopped
        }
      }
      if (session.frictionSrc) {
        try {
          session.frictionSrc.stop();
        } catch (e) {
          // Already stopped
        }
      }
      for (var k = 0; k < session.lfos.length; k++) {
        try {
          session.lfos[k].stop();
        } catch (e) {
          // Already stopped
        }
      }
      for (var j = 0; j < session.nodes.length; j++) {
        try {
          session.nodes[j].disconnect();
        } catch (e) {
          // Already disconnected
        }
      }
    }

    session.forceStop = function (fastFadeSeconds, opts) {
      if (session.cleaned) {
        return;
      }
      if (session.cleanupTimer) {
        clearTimeout(session.cleanupTimer);
        session.cleanupTimer = null;
      }
      var options = opts || {};
      var compTau = typeof options.complementTau === 'number' && options.complementTau > 0
        ? options.complementTau
        : 0;
      var fNow = ctx.currentTime;
      var fStart = typeof options.at === 'number' ? Math.max(fNow, options.at) : (fNow + 0.015);
      var fFade = compTau > 0
        ? null
        : computeExplicitFadeTiming(typeof fastFadeSeconds === 'number' ? fastFadeSeconds : STOP_ALL_FADE_SECONDS);
      var tau = compTau > 0 ? compTau : fFade.tau;
      var span = compTau > 0 ? clamp(9.0 * compTau, 0.45, 12.0) : fFade.span;
      try {
        scheduleTargetFade(session.sessionGain.gain, 0.0, fStart, tau);
        if (fFade) {
          session.sessionGain.gain.setTargetAtTime(0.0, fStart + fFade.fadeSec, fFade.closeTau);
        }
      } catch (e) {
        // Ignore
      }
      if (session.overtoneBloomGain) {
        try {
          session.overtoneBloomGain.gain.cancelScheduledValues(fStart);
        } catch (e) {
          // Ignore
        }
      }
      if (session.frictionLevelGain) {
        try {
          scheduleTargetFade(session.frictionLevelGain.gain, 0.0, fStart, Math.min(0.12, tau));
        } catch (e) {
          // Ignore
        }
      }
      if (session.overtoneBus) {
        try {
          scheduleTargetFade(session.overtoneBus.gain, 0.0, fStart, tau);
        } catch (e) {
          // Ignore
        }
      }
      if (otModDepth) {
        try {
          scheduleTargetFade(otModDepth.gain, 0.0, fStart, tau);
        } catch (e) {
          // Ignore
        }
      }
      session.endTime = fStart + span + 0.06;
      session.cleanupTimer = setTimeout(finishSustainStop, Math.ceil((session.endTime - fNow + 0.05) * 1000));
    };

    this.fadingSustains.add(session);
    this.syncPolyphonyHeadroom();
    session.cleanupTimer = setTimeout(finishSustainStop, Math.ceil((session.endTime - now + 0.05) * 1000));
  };

  MeditationAudioEngine.prototype.stopAll = function (fadeSeconds) {
    var explicitFade = computeExplicitFadeTiming(
      typeof fadeSeconds === 'number' ? fadeSeconds : STOP_ALL_FADE_SECONDS
    );
    var now = this.ctx ? this.ctx.currentTime : 0;
    var stopStart = now + 0.015;
    var targetEndTime = stopStart + explicitFade.span + 0.06;

    var prevFading = Array.from(this.fadingSustains);
    for (var fi = 0; fi < prevFading.length; fi++) {
      var fs = prevFading[fi];
      if (
        fs &&
        !fs.cleaned &&
        (!fs.endTime || fs.endTime > targetEndTime + 0.08) &&
        typeof fs.forceStop === 'function'
      ) {
        fs.forceStop(explicitFade.fadeSec);
      }
    }
    this.stopSustain(explicitFade.fadeSec);
    this.setKeepAlive(false);
    if (!this.ctx) {
      return;
    }
    var ctx = this.ctx;
    var voices = Array.from(this.activeVoices);
    this.fadingVoices.forEach(function (fv) {
      if (fv && !fv.cleaned && fv.endTime > targetEndTime) {
        voices.push(fv);
      }
    });
    for (var i = 0; i < voices.length; i++) {
      var voice = voices[i];
      this.activeVoices.delete(voice);
      voice.evicting = true;
      this.fadingVoices.add(voice);
      if (voice.cleanupTimer) {
        clearTimeout(voice.cleanupTimer);
        voice.cleanupTimer = null;
      }
      try {
        scheduleTargetFade(voice.rootGain.gain, 0.0, stopStart, explicitFade.tau);
        voice.rootGain.gain.setTargetAtTime(0.0, stopStart + explicitFade.fadeSec, explicitFade.closeTau);
      } catch (e) {
        // Ignore
      }
      voice.endTime = voice.endTime ? Math.min(voice.endTime, targetEndTime) : targetEndTime;
      (function (v) {
        function finishStop() {
          if (ctx.state !== 'closed' && ctx.currentTime < v.endTime) {
            var waitMs = Math.max(40, Math.ceil((v.endTime - ctx.currentTime + 0.05) * 1000));
            v.cleanupTimer = setTimeout(finishStop, waitMs);
            return;
          }
          for (var k = 0; k < v.nodesToStop.length; k++) {
            try {
              v.nodesToStop[k].stop();
            } catch (err) {
              // Already stopped
            }
          }
          v.cleanup();
        }
        v.cleanupTimer = setTimeout(finishStop, Math.max(60, Math.ceil((v.endTime - now + 0.05) * 1000)));
      })(voice);
    }
    this.syncPolyphonyHeadroom();
  };

  MeditationAudioEngine.prototype.shutdown = function () {
    this.sustainRequestId += 1;
    this.keepAliveRequestId += 1;
    this.sustainPending = false;
    this.keepAliveWanted = false;

    function disposeSustain(sess) {
      if (!sess) {
        return;
      }
      sess.stopping = true;
      sess.cleaned = true;
      if (sess.cleanupTimer) {
        clearTimeout(sess.cleanupTimer);
        sess.cleanupTimer = null;
      }
      if (sess.oscillators) {
        for (var i = 0; i < sess.oscillators.length; i++) {
          try {
            sess.oscillators[i].osc.stop();
          } catch (e) {
            // Already stopped
          }
        }
      }
      if (sess.frictionSrc) {
        try {
          sess.frictionSrc.stop();
        } catch (e) {
          // Already stopped
        }
      }
      if (sess.lfos) {
        for (var k = 0; k < sess.lfos.length; k++) {
          try {
            sess.lfos[k].stop();
          } catch (e) {
            // Already stopped
          }
        }
      }
      if (sess.nodes) {
        for (var j = 0; j < sess.nodes.length; j++) {
          try {
            sess.nodes[j].disconnect();
          } catch (e) {
            // Already disconnected
          }
        }
      }
    }

    function disposeVoice(v) {
      if (!v) {
        return;
      }
      v.evicting = true;
      v.cleaned = true;
      if (v.cleanupTimer) {
        clearTimeout(v.cleanupTimer);
        v.cleanupTimer = null;
      }
      if (v.nodesToStop) {
        for (var i = 0; i < v.nodesToStop.length; i++) {
          try {
            v.nodesToStop[i].stop();
          } catch (e) {
            // Already stopped
          }
        }
      }
      if (v.nodesToDisconnect) {
        for (var j = 0; j < v.nodesToDisconnect.length; j++) {
          try {
            v.nodesToDisconnect[j].disconnect();
          } catch (e) {
            // Already disconnected
          }
        }
      }
    }

    if (this.sustainSession) {
      disposeSustain(this.sustainSession);
      this.sustainSession = null;
    }
    this.fadingSustains.forEach(disposeSustain);
    this.fadingSustains.clear();
    this.activeVoices.forEach(disposeVoice);
    this.activeVoices.clear();
    this.fadingVoices.forEach(disposeVoice);
    this.fadingVoices.clear();

    if (this.keepAliveNodes) {
      try {
        this.keepAliveNodes.osc.stop();
      } catch (e) {
        // Already stopped
      }
      try {
        this.keepAliveNodes.osc.disconnect();
      } catch (e) {
        // Already disconnected
      }
      try {
        this.keepAliveNodes.gain.disconnect();
      } catch (e) {
        // Already disconnected
      }
      this.keepAliveNodes = null;
    }

    if (this.chorusNodes && this.chorusNodes.lfo) {
      try {
        this.chorusNodes.lfo.stop();
      } catch (e) {
        // Already stopped
      }
    }

    var ctx = this.ctx;
    this.ctx = null;
    this.dryBus = null;
    this.dryPathGain = null;
    this.chorusNodes = null;
    this.masterBus = null;
    this.masterGain = null;
    this.safetyLimiter = null;
    this.analyser = null;
    this.wetBuses = { fork: null, bowl: null, bell: null };
    this.noiseBuffer = null;
    this.frictionBuffer = null;

    if (ctx && ctx.state !== 'closed' && typeof ctx.close === 'function') {
      try {
        var closeRes = ctx.close();
        if (closeRes && typeof closeRes.catch === 'function') {
          closeRes.catch(function () {});
        }
      } catch (e) {
        // Ignore close errors
      }
    }
  };

  MeditationAudioEngine.prototype.sampleAnalyser = function (targetFloatArray) {
    var out = this.analyserSample;
    if (!this.analyser || !this.ctx || this.ctx.state !== 'running' || !targetFloatArray) {
      out.hasAudio = false;
      out.energy = 0;
      return out;
    }
    var len = targetFloatArray.length;
    if (typeof this.analyser.getFloatTimeDomainData === 'function') {
      this.analyser.getFloatTimeDomainData(targetFloatArray);
    } else {
      if (!this.analyserByteData || this.analyserByteData.length < len) {
        this.analyserByteData = new Uint8Array(this.analyser.fftSize);
      }
      if (this.analyserByteData.length >= len) {
        this.analyser.getByteTimeDomainData(this.analyserByteData);
        for (var i = 0; i < len; i++) {
          targetFloatArray[i] = (this.analyserByteData[i] - 128) / 128;
        }
      } else {
        out.hasAudio = false;
        out.energy = 0;
        return out;
      }
    }
    var sumSquares = 0;
    for (var j = 0; j < len; j++) {
      var s = targetFloatArray[j];
      sumSquares += s * s;
    }
    var rms = Math.sqrt(sumSquares / Math.max(1, len));
    out.hasAudio = true;
    out.energy = clamp(rms * 3.2, 0, 1);
    return out;
  };

  global.MeditationAudioEngine = MeditationAudioEngine;
})(window);
