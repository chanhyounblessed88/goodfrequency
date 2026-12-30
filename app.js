(function () {
  'use strict';

  var MIN_FREQ = 40;
  var MAX_FREQ = 1024;
  var LOW_FREQ_WARN_HZ = 200;
  var DEFAULT_FREQ = 432;
  var SLIDER_MAX = 1000;
  var FREQ_LOG_OFFSET = (DEFAULT_FREQ * DEFAULT_FREQ - MIN_FREQ * MAX_FREQ) / (MIN_FREQ + MAX_FREQ - 2 * DEFAULT_FREQ);
  var MIN_INTERVAL = 1;
  var MAX_INTERVAL = 30;
  var MIN_DECAY = 3;
  var MAX_DECAY = 45;
  var STOP_ALL_FADE_SECONDS = 3.3;
  var MIN_FORCE = 20;
  var MAX_FORCE = 100;
  var MIN_BEAT_RATE = 0;
  var MAX_BEAT_RATE = 6;
  var MIN_BEAT_DEPTH = 0;
  var MAX_BEAT_DEPTH = 100;
  var LOG_CURVE_K = 3;
  var CURVE_SLIDER_MAX = 1000;
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var DEFAULT_HELPER_TEXT = '40 ~ 1024 Hz 범위에서 소수점 첫째 자리까지 직접 입력할 수 있습니다.';
  var STORAGE_KEY = 'meditation_freq_gen_v1';
  var STORAGE_SCHEMA_VERSION = 4;
  var DEFAULT_PROFILES = {
    fork: {
      mode: 'strike',
      decay: 12,
      strikeForce: 68,
      beatRate: 0.50,
      beatDepth: 55,
      bodySize: 50,
      intervalSeconds: 14
    },
    bowl: {
      mode: 'sustain',
      decay: 18,
      strikeForce: 65,
      beatRate: 1.05,
      beatDepth: 75,
      bodySize: 50,
      intervalSeconds: 20
    },
    bell: {
      mode: 'strike',
      decay: 24,
      strikeForce: 76,
      beatRate: 0.75,
      beatDepth: 72,
      bodySize: 50,
      intervalSeconds: 26
    }
  };
  var ACCENT_RGB_BY_TIMBRE = {
    fork: '95, 209, 197',
    bowl: '179, 146, 240',
    bell: '216, 164, 92'
  };
  var THEME_COLOR_BY_TIMBRE = {
    fork: '#131d30',
    bowl: '#19152b',
    bell: '#1c1a24'
  };
  var TIMBRE_LABELS = {
    fork: '튜닝 포크',
    bowl: '싱잉볼',
    bell: '청동 종소리'
  };
  var BODY_SIZE_CENTER = 50;
  var BODY_SIZE_SNAP_TOL = 5;
  var BODY_SIZE_META = {
    fork: {
      low: '경량 · 얇게',
      lowShort: '경량',
      mid: '표준',
      high: '가중 · 묵직하게',
      highShort: '가중'
    },
    bowl: {
      low: '소형 · 얇게',
      lowShort: '얇게',
      mid: '표준',
      high: '대형 · 두껍게',
      highShort: '두껍게'
    },
    bell: {
      low: '소형 · 맑게',
      lowShort: '소형',
      mid: '표준',
      high: '대형 · 웅장하게',
      highShort: '대형'
    }
  };

  var engine = new window.MeditationAudioEngine();

  function roundBeatRate(value) {
    return Math.round(clamp(value, MIN_BEAT_RATE, MAX_BEAT_RATE) * 20) / 20;
  }

  function copyProfile(p) {
    return {
      mode: p.mode,
      decay: p.decay,
      strikeForce: p.strikeForce,
      beatRate: p.beatRate,
      beatDepth: p.beatDepth,
      bodySize: p.bodySize,
      intervalSeconds: p.intervalSeconds
    };
  }

  function cloneDefaultProfile(tKey) {
    return copyProfile(DEFAULT_PROFILES[tKey] || DEFAULT_PROFILES.fork);
  }

  function sanitizeProfile(raw, fallback) {
    var src = raw && typeof raw === 'object' ? raw : {};
    var base = fallback || DEFAULT_PROFILES.fork;
    var mode = (src.mode === 'strike' || src.mode === 'sustain' || src.mode === 'interval')
      ? src.mode
      : base.mode;
    var decay = (typeof src.decay === 'number' && Number.isFinite(src.decay))
      ? Math.round(clamp(src.decay, MIN_DECAY, MAX_DECAY))
      : base.decay;
    var strikeForce = (typeof src.strikeForce === 'number' && Number.isFinite(src.strikeForce))
      ? Math.round(clamp(src.strikeForce, MIN_FORCE, MAX_FORCE))
      : base.strikeForce;
    var beatDepth;
    if (typeof src.beatDepth === 'number' && Number.isFinite(src.beatDepth)) {
      beatDepth = Math.round(clamp(src.beatDepth, MIN_BEAT_DEPTH, MAX_BEAT_DEPTH));
    } else if (typeof src.beating === 'number' && Number.isFinite(src.beating)) {
      beatDepth = Math.round(clamp(src.beating, MIN_BEAT_DEPTH, MAX_BEAT_DEPTH));
    } else {
      beatDepth = base.beatDepth;
    }
    var beatRate = (typeof src.beatRate === 'number' && Number.isFinite(src.beatRate))
      ? roundBeatRate(src.beatRate)
      : base.beatRate;
    var bodySize = (typeof src.bodySize === 'number' && Number.isFinite(src.bodySize))
      ? Math.round(clamp(src.bodySize, 0, 100))
      : base.bodySize;
    var intervalSeconds = (typeof src.intervalSeconds === 'number' && Number.isFinite(src.intervalSeconds))
      ? Math.round(clamp(src.intervalSeconds, MIN_INTERVAL, MAX_INTERVAL))
      : base.intervalSeconds;
    return {
      mode: mode,
      decay: decay,
      strikeForce: strikeForce,
      beatRate: beatRate,
      beatDepth: beatDepth,
      bodySize: bodySize,
      intervalSeconds: intervalSeconds
    };
  }

  var state = {
    freq: DEFAULT_FREQ,
    timbre: 'fork',
    mode: DEFAULT_PROFILES.fork.mode,
    sustainActive: false,
    intervalActive: false,
    stoppingAll: false,
    intervalSeconds: DEFAULT_PROFILES.fork.intervalSeconds,
    intervalRemaining: DEFAULT_PROFILES.fork.intervalSeconds,
    intervalNextAt: 0,
    intervalTimerId: null,
    volume: 65,
    muted: false,
    decay: DEFAULT_PROFILES.fork.decay,
    strikeForce: DEFAULT_PROFILES.fork.strikeForce,
    beatRate: DEFAULT_PROFILES.fork.beatRate,
    beatDepth: DEFAULT_PROFILES.fork.beatDepth,
    profiles: {
      fork: cloneDefaultProfile('fork'),
      bowl: cloneDefaultProfile('bowl'),
      bell: cloneDefaultProfile('bell')
    },
    lastBreathSpawn: 0
  };

  function loadProfileIntoState(tKey) {
    var profile = state.profiles[tKey] || state.profiles.fork;
    state.mode = profile.mode;
    state.decay = profile.decay;
    state.strikeForce = profile.strikeForce;
    state.beatRate = profile.beatRate;
    state.beatDepth = profile.beatDepth;
    state.intervalSeconds = profile.intervalSeconds;
    state.intervalRemaining = profile.intervalSeconds;
    return profile;
  }

  var saveSettingsTimerId = null;
  var isInitializing = true;
  var nativeUiVisible = !document.hidden;
  var lastNativeStateJson = '';
  var nativeAudioMonitorId = null;
  var wakeLockSentinel = null;
  var wakeLockPending = false;
  var strikeAnimTimerId = null;
  var sustainActionId = 0;
  var resizeRafId = null;
  var cachedAccentRgb = ACCENT_RGB_BY_TIMBRE.fork;
  var rafId = null;
  var lastFrameTime = 0;
  var idleFrames = 0;
  var rippleMetrics = { cssWidth: 280, cssHeight: 280, dpr: 1 };
  var waveformMetrics = { cssWidth: 640, cssHeight: 84, dpr: 1 };

  var dom = {
    body: document.body,
    timbreBtns: Array.from(document.querySelectorAll('.timbre-btn')),
    orbTimbreTag: document.getElementById('orb-timbre-tag'),
    triggerBtn: document.getElementById('trigger-btn'),
    freqReadout: document.getElementById('freq-readout'),
    pitchReadout: document.getElementById('pitch-readout'),
    actionHint: document.getElementById('action-hint'),
    modeBtns: Array.from(document.querySelectorAll('.mode-btn')),
    intervalPanel: document.getElementById('interval-panel'),
    intervalPills: Array.from(document.querySelectorAll('.interval-pill')),
    intervalInput: document.getElementById('interval-input'),
    intervalSlider: document.getElementById('interval-slider'),
    intervalNudgeBtns: Array.from(document.querySelectorAll('.interval-nudge-btn')),
    stopAllBtn: document.getElementById('stop-all-btn'),
    presetBtns: Array.from(document.querySelectorAll('.preset-btn')),
    lowFreqNotice: document.getElementById('low-freq-notice'),
    freqSlider: document.getElementById('freq-slider'),
    freqScaleTicks: Array.from(document.querySelectorAll('#freq-scale-ticks span[data-freq]')),
    freqInput: document.getElementById('freq-input'),
    freqHelper: document.getElementById('freq-helper'),
    nudgeBtns: Array.from(document.querySelectorAll('.nudge-btn')),
    muteBtn: document.getElementById('mute-btn'),
    iconVolumeOn: document.getElementById('icon-volume-on'),
    iconVolumeOff: document.getElementById('icon-volume-off'),
    volumeSlider: document.getElementById('volume-slider'),
    volumeValue: document.getElementById('volume-value'),
    decaySlider: document.getElementById('decay-slider'),
    decayLabel: document.getElementById('decay-label'),
    decayValue: document.getElementById('decay-value'),
    forceSlider: document.getElementById('force-slider'),
    forceLabel: document.getElementById('force-label'),
    forceValue: document.getElementById('force-value'),
    beatRateSlider: document.getElementById('beat-rate-slider'),
    beatRateValue: document.getElementById('beat-rate-value'),
    beatDepthSlider: document.getElementById('beat-depth-slider'),
    beatDepthValue: document.getElementById('beat-depth-value'),
    beatStatusBadge: document.getElementById('beat-status-badge'),
    beatPresetBtns: Array.from(document.querySelectorAll('.beat-preset-btn')),
    bodySizeValue: document.getElementById('body-size-value'),
    bodySizeBtns: Array.from(document.querySelectorAll('.body-size-btn')),
    bodySizeSlider: document.getElementById('body-size-slider'),
    bodyTickLow: document.getElementById('body-tick-low'),
    bodyTickHigh: document.getElementById('body-tick-high'),
    rippleCanvas: document.getElementById('ripple-canvas'),
    waveformCanvas: document.getElementById('waveform-canvas'),
    waveformStatus: document.getElementById('waveform-status'),
    wakeBadge: document.getElementById('wake-badge'),
    themeColorMeta: document.getElementById('theme-color-meta'),
    srStatus: document.getElementById('sr-status')
  };

  var rippleCtx = dom.rippleCanvas ? dom.rippleCanvas.getContext('2d') : null;
  var waveformCtx = dom.waveformCanvas ? dom.waveformCanvas.getContext('2d') : null;

  var ripples = [];
  var waveformBuffer = new Float32Array(2048);
  var waveformDisplayPeak = 0.46;
  var reducedMotionQuery = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : { matches: false };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function round1(value) {
    return Math.round(value * 10) / 10;
  }

  function clampFreq(value) {
    return round1(clamp(value, MIN_FREQ, MAX_FREQ));
  }

  function getNowMs() {
    return window.performance && typeof window.performance.now === 'function'
      ? window.performance.now()
      : Date.now();
  }

  function loadSavedSettings() {
    try {
      if (!window.localStorage) {
        return;
      }
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return;
      }
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') {
        return;
      }
      if (typeof parsed.freq === 'number' && Number.isFinite(parsed.freq)) {
        state.freq = clampFreq(parsed.freq);
      }
      if (parsed.timbre === 'fork' || parsed.timbre === 'bowl' || parsed.timbre === 'bell') {
        state.timbre = parsed.timbre;
      }
      if (typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)) {
        state.volume = Math.round(clamp(parsed.volume, 0, 100));
      }
      if (typeof parsed.muted === 'boolean') {
        state.muted = parsed.muted;
      }
      var hasV2OrNewerProfiles = parsed.version >= 2 && parsed.profiles && typeof parsed.profiles === 'object';
      var legacyV3Defaults = {
        fork: { decay: 18, intervalSeconds: 20 },
        bowl: { decay: 28, intervalSeconds: 25 },
        bell: { decay: 36, intervalSeconds: 30 }
      };
      ['fork', 'bowl', 'bell'].forEach(function (tKey) {
        if (hasV2OrNewerProfiles) {
          var profile = sanitizeProfile(parsed.profiles[tKey], DEFAULT_PROFILES[tKey]);
          if (parsed.version < 4) {
            var oldDef = legacyV3Defaults[tKey];
            if (oldDef && profile.decay === oldDef.decay) {
              profile.decay = DEFAULT_PROFILES[tKey].decay;
            }
            if (oldDef && profile.intervalSeconds === oldDef.intervalSeconds) {
              profile.intervalSeconds = DEFAULT_PROFILES[tKey].intervalSeconds;
            }
          }
          state.profiles[tKey] = profile;
        } else {
          state.profiles[tKey] = cloneDefaultProfile(tKey);
          if (parsed.bodySizes && typeof parsed.bodySizes === 'object') {
            var legacyBody = parsed.bodySizes[tKey];
            if (typeof legacyBody === 'number' && Number.isFinite(legacyBody)) {
              state.profiles[tKey].bodySize = Math.round(clamp(legacyBody, 0, 100));
            }
          }
        }
      });
      loadProfileIntoState(state.timbre);
    } catch (e) {
      // Ignore storage access or parse errors
    }
  }

  function saveSettingsNow() {
    if (saveSettingsTimerId !== null) {
      clearTimeout(saveSettingsTimerId);
      saveSettingsTimerId = null;
    }
    if (isInitializing) {
      return;
    }
    try {
      if (!window.localStorage) {
        return;
      }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
        version: STORAGE_SCHEMA_VERSION,
        freq: state.freq,
        timbre: state.timbre,
        volume: state.volume,
        muted: state.muted,
        mode: state.mode,
        intervalSeconds: state.intervalSeconds,
        decay: state.decay,
        strikeForce: state.strikeForce,
        beatRate: state.beatRate,
        beatDepth: state.beatDepth,
        bodySizes: {
          fork: state.profiles.fork.bodySize,
          bowl: state.profiles.bowl.bodySize,
          bell: state.profiles.bell.bodySize
        },
        profiles: {
          fork: copyProfile(state.profiles.fork),
          bowl: copyProfile(state.profiles.bowl),
          bell: copyProfile(state.profiles.bell)
        }
      }));
    } catch (e) {
      // Ignore storage quota or private-mode errors
    }
  }

  function scheduleSaveSettings() {
    if (isInitializing) {
      return;
    }
    if (saveSettingsTimerId !== null) {
      clearTimeout(saveSettingsTimerId);
    }
    saveSettingsTimerId = setTimeout(saveSettingsNow, 180);
  }

  function updateWakeBadge() {
    if (dom.wakeBadge) {
      dom.wakeBadge.hidden = !wakeLockSentinel;
    }
  }

  function releaseWakeLock() {
    var sentinel = wakeLockSentinel;
    wakeLockSentinel = null;
    updateWakeBadge();
    if (sentinel && typeof sentinel.release === 'function') {
      sentinel.release().catch(function () {
        // Ignore release errors
      });
    }
  }

  function syncWakeLock() {
    var shouldHold = (state.sustainActive || state.intervalActive) && !document.hidden;
    if (!shouldHold) {
      releaseWakeLock();
      return;
    }
    if (wakeLockSentinel || wakeLockPending) {
      return;
    }
    if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') {
      return;
    }
    wakeLockPending = true;
    try {
      navigator.wakeLock.request('screen').then(function (sentinel) {
        wakeLockPending = false;
        var stillNeeded = (state.sustainActive || state.intervalActive) && !document.hidden;
        if (!stillNeeded) {
          sentinel.release().catch(function () {});
          return;
        }
        wakeLockSentinel = sentinel;
        sentinel.addEventListener('release', function () {
          if (wakeLockSentinel === sentinel) {
            wakeLockSentinel = null;
            updateWakeBadge();
          }
        });
        updateWakeBadge();
      }).catch(function () {
        wakeLockPending = false;
        updateWakeBadge();
      });
    } catch (e) {
      wakeLockPending = false;
      updateWakeBadge();
    }
  }

  function freqToSliderRatio(freq) {
    var clamped = clampFreq(freq);
    return Math.log((clamped + FREQ_LOG_OFFSET) / (MIN_FREQ + FREQ_LOG_OFFSET)) /
      Math.log((MAX_FREQ + FREQ_LOG_OFFSET) / (MIN_FREQ + FREQ_LOG_OFFSET));
  }

  function sliderToFreq(pos) {
    var ratio = clamp(pos, 0, SLIDER_MAX) / SLIDER_MAX;
    var shiftedMin = MIN_FREQ + FREQ_LOG_OFFSET;
    var shiftedMax = MAX_FREQ + FREQ_LOG_OFFSET;
    return round1(shiftedMin * Math.pow(shiftedMax / shiftedMin, ratio) - FREQ_LOG_OFFSET);
  }

  function freqToSlider(freq) {
    return Math.round(freqToSliderRatio(freq) * SLIDER_MAX);
  }

  function syncFreqScaleTicks() {
    for (var i = 0; i < dom.freqScaleTicks.length; i++) {
      var tickEl = dom.freqScaleTicks[i];
      var tickFreq = Number(tickEl.getAttribute('data-freq'));
      if (!Number.isFinite(tickFreq)) {
        continue;
      }
      var ratio = clamp(freqToSliderRatio(tickFreq), 0, 1);
      tickEl.style.setProperty('--tick-ratio', ratio.toFixed(6));
      tickEl.style.setProperty('--tick-pct', (ratio * 100).toFixed(2) + '%');
    }
  }

  function logSliderRatio(pos) {
    var t = clamp(pos, 0, CURVE_SLIDER_MAX) / CURVE_SLIDER_MAX;
    return Math.log(1 + LOG_CURVE_K * t) / Math.log(1 + LOG_CURVE_K);
  }

  function ratioToLogSlider(u) {
    var c = clamp(u, 0, 1);
    return Math.round(CURVE_SLIDER_MAX * (Math.pow(1 + LOG_CURVE_K, c) - 1) / LOG_CURVE_K);
  }

  function sliderToForce(pos) {
    return Math.round(MIN_FORCE + (MAX_FORCE - MIN_FORCE) * logSliderRatio(pos));
  }

  function forceToSlider(pct) {
    return ratioToLogSlider((clamp(pct, MIN_FORCE, MAX_FORCE) - MIN_FORCE) / (MAX_FORCE - MIN_FORCE));
  }

  function freqToNoteLabel(freq) {
    var midiFloat = 69 + 12 * (Math.log(freq / 440) / Math.log(2));
    var midiNearest = Math.round(midiFloat);
    var cents = Math.round((midiFloat - midiNearest) * 100);
    var noteName = NOTE_NAMES[((midiNearest % 12) + 12) % 12];
    var octave = Math.floor(midiNearest / 12) - 1;
    var centsText = cents === 0 ? '' : ' ' + (cents > 0 ? '+' + cents : cents) + '¢';
    return noteName + octave + centsText;
  }

  function setSliderFill(inputEl, min, max, value) {
    if (!inputEl) {
      return;
    }
    var ratio = clamp((value - min) / (max - min), 0, 1);
    inputEl.style.setProperty('--fill-ratio', ratio.toFixed(6));
    inputEl.style.setProperty('--fill-pct', (ratio * 100).toFixed(2) + '%');
  }

  function findMatchingPreset(freq) {
    for (var i = 0; i < dom.presetBtns.length; i++) {
      var btnFreq = Number(dom.presetBtns[i].getAttribute('data-freq'));
      if (Math.abs(btnFreq - freq) < 0.05) {
        return dom.presetBtns[i];
      }
    }
    return null;
  }

  function announce(message) {
    if (dom.srStatus) {
      dom.srStatus.textContent = message;
    }
  }

  function showHelperMessage(text, isWarning) {
    dom.freqHelper.textContent = text;
    dom.freqHelper.classList.toggle('is-warning', Boolean(isWarning));
  }

  function isBowlSustainContext() {
    return state.timbre === 'bowl' && state.mode === 'sustain';
  }

  function updateTimbreModeLabels() {
    var bowlSustain = isBowlSustainContext();
    if (dom.forceLabel) {
      dom.forceLabel.textContent = bowlSustain ? '문지르기 강도' : '타격 강도';
    }
    if (dom.decayLabel) {
      dom.decayLabel.textContent = state.mode === 'sustain' ? '정지 여운' : '여운 길이';
    }
  }

  function updateTriggerUI() {
    var isRunning =
      (state.mode === 'sustain' && state.sustainActive) ||
      (state.mode === 'interval' && state.intervalActive);

    dom.triggerBtn.classList.toggle('is-active', isRunning);
    dom.triggerBtn.setAttribute('aria-pressed', isRunning ? 'true' : 'false');

    if (state.mode === 'strike') {
      dom.actionHint.textContent = '눌러서 울리기';
    } else if (state.mode === 'sustain') {
      if (state.timbre === 'bowl') {
        dom.actionHint.textContent = state.sustainActive
          ? '싱잉볼 공명 중 · 눌러서 여운 정지'
          : '눌러서 림 문지르기 시작';
      } else {
        dom.actionHint.textContent = state.sustainActive
          ? '지속 울림 중 · 눌러서 여운 정지'
          : '눌러서 지속 울림 시작';
      }
    } else {
      dom.actionHint.textContent = state.intervalActive
        ? '자동 반복 중 · ' + state.intervalRemaining + '초'
        : '눌러서 ' + state.intervalSeconds + '초 반복 시작';
    }
  }

  function spawnRipple(strength) {
    if (reducedMotionQuery.matches) {
      return;
    }
    var stageSize = Math.min(rippleMetrics.cssWidth || 280, rippleMetrics.cssHeight || 280);
    var startRadius = stageSize * 0.355;
    ripples.push({
      startRadius: startRadius,
      radius: startRadius,
      maxRadius: stageSize * 0.49,
      alpha: Math.min(0.75, 0.22 + (strength || 0.6) * 0.48),
      speed: 0.48 + (strength || 0.6) * 0.45,
      lineWidth: 1.2 + (strength || 0.6) * 1.7
    });
    if (ripples.length > 16) {
      ripples.shift();
    }
    ensureVisualLoop();
  }

  function isVisualUiVisible() {
    return !document.hidden && nativeUiVisible;
  }

  function clearNativeAudioMonitor() {
    if (nativeAudioMonitorId !== null) {
      clearInterval(nativeAudioMonitorId);
      nativeAudioMonitorId = null;
    }
  }

  function notifyNativeBridge(force) {
    if (!window.AndroidNativeBridge || typeof window.AndroidNativeBridge.onStateChanged !== 'function') {
      return;
    }
    var hasActive = Boolean(engine.hasActiveAudio());
    if (!hasActive && state.stoppingAll && !state.sustainActive && !state.intervalActive) {
      state.stoppingAll = false;
    }
    var payload = {
      mode: state.mode,
      timbre: state.timbre,
      timbreLabel: TIMBRE_LABELS[state.timbre] || TIMBRE_LABELS.fork,
      freq: state.freq,
      intervalSeconds: state.intervalSeconds,
      sustainActive: state.sustainActive,
      intervalActive: state.intervalActive,
      hasActiveAudio: hasActive,
      stopping: state.stoppingAll,
      canPlayFromNotification: state.mode === 'sustain' || state.mode === 'interval'
    };
    var json = JSON.stringify(payload);
    if (!force && json === lastNativeStateJson) {
      return;
    }
    lastNativeStateJson = json;
    try {
      window.AndroidNativeBridge.onStateChanged(json);
    } catch (e) {
      // Ignore bridge call errors
    }
  }

  function ensureNativeAudioMonitor() {
    if (!window.AndroidNativeBridge) {
      return;
    }
    if (nativeAudioMonitorId !== null) {
      return;
    }
    nativeAudioMonitorId = setInterval(function () {
      var active = Boolean(engine.hasActiveAudio()) || state.sustainActive || state.intervalActive;
      if (!active) {
        state.stoppingAll = false;
        clearNativeAudioMonitor();
        notifyNativeBridge(true);
      } else {
        notifyNativeBridge(false);
      }
    }, 500);
  }

  function triggerStrike(forceOverride) {
    state.stoppingAll = false;
    var force = typeof forceOverride === 'number'
      ? clamp(forceOverride, 0.2, 1.0)
      : clamp(state.strikeForce / 100, 0.2, 1.0);

    dom.triggerBtn.classList.add('is-striking');
    if (strikeAnimTimerId !== null) {
      clearTimeout(strikeAnimTimerId);
    }
    strikeAnimTimerId = setTimeout(function () {
      dom.triggerBtn.classList.remove('is-striking');
      strikeAnimTimerId = null;
    }, 150);

    spawnRipple(0.35 + force * 0.65);
    ensureVisualLoop();
    engine.strike(state.freq, force).then(function () {
      ensureNativeAudioMonitor();
      notifyNativeBridge(true);
    }).catch(function () {
      showHelperMessage('오디오 장치를 활성화하지 못했습니다. 페이지를 다시 클릭해 주세요.', true);
    });
  }

  function setFrequency(nextFreq, options) {
    var opts = options || {};
    var clamped = clampFreq(nextFreq);
    state.freq = clamped;

    dom.freqReadout.textContent = clamped.toFixed(1);

    if (dom.lowFreqNotice) {
      dom.lowFreqNotice.hidden = clamped > LOW_FREQ_WARN_HZ;
    }

    var matchedBtn = findMatchingPreset(clamped);
    var noteLabel = freqToNoteLabel(clamped);
    if (matchedBtn) {
      var presetLabel = matchedBtn.getAttribute('data-label');
      dom.pitchReadout.textContent = presetLabel + ' · ' + noteLabel;
    } else {
      dom.pitchReadout.textContent = '음정 기준 · ' + noteLabel;
    }

    var sliderPos = (opts.source === 'slider' && typeof opts.explicitPos === 'number')
      ? clamp(opts.explicitPos, 0, SLIDER_MAX)
      : freqToSlider(clamped);
    if (opts.source !== 'slider') {
      dom.freqSlider.value = String(sliderPos);
    }
    setSliderFill(dom.freqSlider, 0, SLIDER_MAX, sliderPos);
    if (dom.freqSlider) {
      dom.freqSlider.setAttribute('aria-valuetext', clamped.toFixed(1) + ' Hz');
    }

    if (opts.source !== 'input-typing') {
      dom.freqInput.value = clamped.toFixed(1);
    }

    for (var i = 0; i < dom.presetBtns.length; i++) {
      var btn = dom.presetBtns[i];
      var isMatch = btn === matchedBtn;
      btn.classList.toggle('is-active', isMatch);
      btn.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
    }

    if (state.sustainActive) {
      engine.updateSustainFreq(clamped);
    }

    if (opts.playPreview) {
      if (state.mode === 'sustain' && state.sustainActive) {
        spawnRipple(0.45);
      } else if (state.timbre === 'bowl' && state.mode === 'sustain' && !state.sustainActive) {
        startSustainMode();
      } else if (state.mode === 'interval' && state.intervalActive) {
        triggerStrike();
        resetIntervalCountdown();
      } else {
        triggerStrike();
      }
    }

    if (opts.source !== 'init') {
      scheduleSaveSettings();
    }
    notifyNativeBridge(false);
  }

  function clearIntervalTimer() {
    if (state.intervalTimerId !== null) {
      clearInterval(state.intervalTimerId);
      state.intervalTimerId = null;
    }
  }

  function resetIntervalCountdown() {
    state.intervalRemaining = state.intervalSeconds;
    state.intervalNextAt = getNowMs() + state.intervalSeconds * 1000;
    updateTriggerUI();
  }

  function tickIntervalLoop() {
    if (!state.intervalActive) {
      return;
    }
    var now = getNowMs();
    if (now >= state.intervalNextAt) {
      triggerStrike();
      state.intervalNextAt = now + state.intervalSeconds * 1000;
      state.intervalRemaining = state.intervalSeconds;
      updateTriggerUI();
      return;
    }
    var nextRemaining = Math.max(1, Math.ceil((state.intervalNextAt - now) / 1000));
    if (nextRemaining !== state.intervalRemaining) {
      state.intervalRemaining = nextRemaining;
      updateTriggerUI();
    }
  }

  function startIntervalLoop() {
    clearIntervalTimer();
    state.stoppingAll = false;
    state.intervalActive = true;
    state.intervalRemaining = state.intervalSeconds;
    state.intervalNextAt = getNowMs() + state.intervalSeconds * 1000;
    engine.setKeepAlive(true);
    triggerStrike();
    updateTriggerUI();
    syncWakeLock();
    ensureVisualLoop();
    ensureNativeAudioMonitor();
    notifyNativeBridge(true);
    announce(state.intervalSeconds + '초 간격 자동 반복을 시작했습니다.');

    state.intervalTimerId = setInterval(tickIntervalLoop, 250);
  }

  function stopIntervalLoop() {
    if (!state.intervalActive) {
      return;
    }
    state.intervalActive = false;
    state.intervalNextAt = 0;
    clearIntervalTimer();
    engine.setKeepAlive(false);
    state.intervalRemaining = state.intervalSeconds;
    updateTriggerUI();
    syncWakeLock();
    notifyNativeBridge(false);
  }

  function startSustainMode() {
    var actionId = ++sustainActionId;
    state.stoppingAll = false;
    state.sustainActive = true;
    spawnRipple(0.75);
    updateTriggerUI();
    syncWakeLock();
    ensureVisualLoop();
    ensureNativeAudioMonitor();
    notifyNativeBridge(true);
    engine.startSustain(state.freq).then(function () {
      notifyNativeBridge(true);
    }).catch(function () {
      if (actionId !== sustainActionId) {
        return;
      }
      state.sustainActive = false;
      updateTriggerUI();
      syncWakeLock();
      notifyNativeBridge(true);
      showHelperMessage('오디오 장치를 활성화하지 못했습니다. 페이지를 다시 클릭해 주세요.', true);
    });
    announce(state.freq.toFixed(1) + ' 헤르츠 지속 울림을 시작했습니다.');
  }

  function stopSustainMode(fadeSeconds) {
    if (!state.sustainActive) {
      return;
    }
    sustainActionId += 1;
    state.sustainActive = false;
    engine.stopSustain(fadeSeconds);
    updateTriggerUI();
    syncWakeLock();
    ensureNativeAudioMonitor();
    notifyNativeBridge(false);
  }

  function handleMainTrigger(event) {
    if (state.mode === 'strike') {
      var effectiveForce = state.strikeForce / 100;
      if (event && event.detail > 0 && typeof event.clientX === 'number') {
        var rect = dom.triggerBtn.getBoundingClientRect();
        var cx = rect.left + rect.width / 2;
        var cy = rect.top + rect.height / 2;
        var radius = Math.max(1, rect.width / 2);
        var distRatio = Math.min(1, Math.hypot(event.clientX - cx, event.clientY - cy) / radius);
        effectiveForce = clamp(effectiveForce * (1.10 - 0.20 * distRatio), 0.2, 1.0);
      }
      triggerStrike(effectiveForce);
    } else if (state.mode === 'sustain') {
      if (state.sustainActive) {
        stopSustainMode();
        announce('지속 울림을 정지했습니다.');
      } else {
        startSustainMode();
      }
    } else {
      if (state.intervalActive) {
        stopIntervalLoop();
        announce('자동 반복을 정지했습니다.');
      } else {
        startIntervalLoop();
      }
    }
  }

  function stopEverything() {
    var hadAudio = Boolean(engine.hasActiveAudio()) || state.sustainActive || state.intervalActive;
    state.stoppingAll = hadAudio;
    stopSustainMode(STOP_ALL_FADE_SECONDS);
    stopIntervalLoop();
    engine.setKeepAlive(false);
    engine.stopAll(STOP_ALL_FADE_SECONDS);
    syncWakeLock();
    updateTriggerUI();
    if (hadAudio) {
      ensureNativeAudioMonitor();
    }
    notifyNativeBridge(true);
    announce('모든 소리를 정지했습니다.');
  }

  function setTimbre(timbre, opts) {
    var options = opts || {};
    if (timbre !== 'fork' && timbre !== 'bowl' && timbre !== 'bell') {
      return;
    }
    state.timbre = timbre;
    cachedAccentRgb = ACCENT_RGB_BY_TIMBRE[timbre] || ACCENT_RGB_BY_TIMBRE.fork;
    dom.body.setAttribute('data-timbre', timbre);
    dom.orbTimbreTag.textContent = TIMBRE_LABELS[timbre] || TIMBRE_LABELS.fork;
    if (dom.themeColorMeta) {
      dom.themeColorMeta.setAttribute('content', THEME_COLOR_BY_TIMBRE[timbre] || THEME_COLOR_BY_TIMBRE.fork);
    }

    for (var i = 0; i < dom.timbreBtns.length; i++) {
      var btn = dom.timbreBtns[i];
      var active = btn.getAttribute('data-timbre') === timbre;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    var targetProfile = loadProfileIntoState(timbre);

    // Detach outgoing sustain BEFORE applying target timbre's parameters so its fading tail isn't bent
    var shouldContinueSustain = state.sustainActive && targetProfile.mode === 'sustain';
    if (state.sustainActive && !shouldContinueSustain) {
      stopSustainMode(0.65);
    } else if (shouldContinueSustain) {
      engine.stopSustain(0.65);
    }
    if (state.intervalActive && targetProfile.mode !== 'interval') {
      stopIntervalLoop();
    }

    engine.setDecay(targetProfile.decay);
    engine.setStrikeForce(targetProfile.strikeForce / 100);
    engine.setBeatRate(targetProfile.beatRate);
    engine.setBeatDepth(targetProfile.beatDepth / 100);
    engine.setBodySize(timbre, (targetProfile.bodySize - BODY_SIZE_CENTER) / BODY_SIZE_CENTER);
    engine.setTimbre(timbre);

    if (shouldContinueSustain) {
      var switchActionId = ++sustainActionId;
      engine.startSustain(state.freq).catch(function () {
        if (switchActionId !== sustainActionId) {
          return;
        }
        state.sustainActive = false;
        updateTriggerUI();
        syncWakeLock();
        showHelperMessage('오디오 장치를 활성화하지 못했습니다. 페이지를 다시 클릭해 주세요.', true);
      });
    }

    setPlaybackMode(targetProfile.mode, { silent: true, force: true, fromTimbreSwitch: true });
    applyDecay(true, true);
    applyStrikeForce(true, undefined, true);
    applyBeatRate(true, true);
    applyBeatDepth(true, true);
    applyBodySize(true, true);
    setIntervalSeconds(state.intervalSeconds, { source: 'init' });
    updateTimbreModeLabels();
    updateTriggerUI();

    if (rafId === null) {
      drawRestingVisuals();
    }
    if (!options.silent) {
      scheduleSaveSettings();
      announce((TIMBRE_LABELS[timbre] || TIMBRE_LABELS.fork) + ' 음색으로 전환했습니다.');
    }
    notifyNativeBridge(false);
  }

  function setPlaybackMode(mode, opts) {
    var options = opts || {};
    if (mode !== 'strike' && mode !== 'sustain' && mode !== 'interval') {
      return;
    }
    if (state.mode === mode && !options.force) {
      return;
    }

    if (state.mode === 'sustain' && mode !== 'sustain') {
      stopSustainMode(0.65);
    }
    if (state.mode === 'interval' && mode !== 'interval') {
      stopIntervalLoop();
    }

    state.mode = mode;
    if (state.profiles[state.timbre]) {
      state.profiles[state.timbre].mode = mode;
    }

    for (var i = 0; i < dom.modeBtns.length; i++) {
      var btn = dom.modeBtns[i];
      var active = btn.getAttribute('data-mode') === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    dom.intervalPanel.hidden = mode !== 'interval';
    updateTimbreModeLabels();
    if (!options.fromTimbreSwitch) {
      applyStrikeForce(false);
    }
    updateTriggerUI();
    if (!options.silent) {
      scheduleSaveSettings();
    }
    notifyNativeBridge(false);
  }

  function applyVolume(syncSlider) {
    var effective = state.muted ? 0 : state.volume / 100;
    engine.setVolume(effective);

    if (syncSlider !== false && dom.volumeSlider) {
      dom.volumeSlider.value = String(state.volume);
    }
    if (dom.volumeSlider) {
      dom.volumeSlider.classList.toggle('is-muted', state.muted);
    }
    dom.volumeValue.textContent = state.muted ? '음소거' : state.volume + '%';
    if (dom.volumeSlider) {
      dom.volumeSlider.setAttribute('aria-valuetext', dom.volumeValue.textContent);
    }
    dom.muteBtn.classList.toggle('is-muted', state.muted);
    dom.muteBtn.setAttribute('aria-pressed', state.muted ? 'true' : 'false');
    dom.iconVolumeOn.toggleAttribute('hidden', state.muted);
    dom.iconVolumeOff.toggleAttribute('hidden', !state.muted);
    setSliderFill(dom.volumeSlider, 0, 100, state.volume);
  }

  function updateWaveformStatus() {
    if (dom.waveformStatus) {
      var prefix = isBowlSustainContext() ? '문지르기 강도 ' : '타격 강도 ';
      if (state.beatDepth <= 0) {
        dom.waveformStatus.textContent = prefix + state.strikeForce + '% · 맥놀이 비활성';
      } else if (state.beatRate <= 0.001) {
        dom.waveformStatus.textContent = prefix + state.strikeForce + '% · 맥놀이 0.00 Hz 정지';
      } else {
        dom.waveformStatus.textContent = prefix + state.strikeForce + '% · 맥놀이 ' + state.beatRate.toFixed(2) + ' Hz · ' + state.beatDepth + '%';
      }
    }
  }

  function syncBeatStatusUI() {
    var isDisabled = state.beatDepth <= 0;
    var isZeroRate = !isDisabled && state.beatRate <= 0.001;

    if (dom.beatStatusBadge) {
      var showBadge = isDisabled || isZeroRate;
      dom.beatStatusBadge.hidden = !showBadge;
      dom.beatStatusBadge.classList.toggle('is-disabled', isDisabled);
      dom.beatStatusBadge.classList.toggle('is-paused', isZeroRate);
      if (isDisabled) {
        dom.beatStatusBadge.textContent = '비활성 · 깊이 0%';
      } else if (isZeroRate) {
        dom.beatStatusBadge.textContent = '0 Hz · 정지';
      } else {
        dom.beatStatusBadge.textContent = '';
      }
    }

    if (dom.beatRateSlider) {
      dom.beatRateSlider.classList.toggle('is-muted', isDisabled);
    }

    for (var i = 0; i < dom.beatPresetBtns.length; i++) {
      var btn = dom.beatPresetBtns[i];
      var btnRate = Number(btn.getAttribute('data-beat-rate'));
      var btnDepth = Number(btn.getAttribute('data-beat-depth'));
      var active = Math.abs(btnRate - state.beatRate) < 0.005 && btnDepth === state.beatDepth;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    updateWaveformStatus();
  }

  function applyDecay(syncSlider, skipEngine) {
    state.decay = Math.round(clamp(state.decay, MIN_DECAY, MAX_DECAY));
    if (state.profiles[state.timbre]) {
      state.profiles[state.timbre].decay = state.decay;
    }
    if (!skipEngine) {
      engine.setDecay(state.decay);
    }
    dom.decayValue.textContent = state.decay + '초';
    if (syncSlider !== false) {
      dom.decaySlider.value = String(state.decay);
    }
    setSliderFill(dom.decaySlider, MIN_DECAY, MAX_DECAY, state.decay);
    if (dom.decaySlider) {
      dom.decaySlider.setAttribute('aria-valuetext', state.decay + '초');
    }
  }

  function applyStrikeForce(syncSlider, explicitPos, skipEngine) {
    if (state.profiles[state.timbre]) {
      state.profiles[state.timbre].strikeForce = state.strikeForce;
    }
    if (!skipEngine) {
      engine.setStrikeForce(state.strikeForce / 100);
    }
    var bowlSustain = isBowlSustainContext();
    var label;
    if (bowlSustain) {
      label = state.strikeForce <= 40 ? '부드럽게' : (state.strikeForce <= 78 ? '균형' : '풍부하게');
    } else {
      label = state.strikeForce <= 40 ? '부드럽게' : (state.strikeForce <= 78 ? '보통' : '강하게');
    }
    dom.forceValue.textContent = state.strikeForce + '% · ' + label;
    var pos = typeof explicitPos === 'number' ? explicitPos : forceToSlider(state.strikeForce);
    if (syncSlider !== false) {
      dom.forceSlider.value = String(pos);
    }
    setSliderFill(dom.forceSlider, 0, CURVE_SLIDER_MAX, pos);
    if (dom.forceSlider) {
      dom.forceSlider.setAttribute('aria-valuetext', dom.forceValue.textContent);
    }
    updateWaveformStatus();
  }

  function applyBeatRate(syncSlider, skipEngine, skipStatusSync) {
    state.beatRate = roundBeatRate(state.beatRate);
    if (state.profiles[state.timbre]) {
      state.profiles[state.timbre].beatRate = state.beatRate;
    }
    if (!skipEngine) {
      engine.setBeatRate(state.beatRate);
    }
    if (dom.beatRateValue) {
      dom.beatRateValue.textContent = state.beatRate <= 0.001
        ? '0.00 Hz · 정지'
        : state.beatRate.toFixed(2) + ' Hz';
    }
    if (syncSlider !== false && dom.beatRateSlider) {
      dom.beatRateSlider.value = state.beatRate.toFixed(2);
    }
    setSliderFill(dom.beatRateSlider, MIN_BEAT_RATE, MAX_BEAT_RATE, state.beatRate);
    if (dom.beatRateSlider && dom.beatRateValue) {
      dom.beatRateSlider.setAttribute('aria-valuetext', dom.beatRateValue.textContent);
    }
    if (!skipStatusSync) {
      syncBeatStatusUI();
    }
  }

  function applyBeatDepth(syncSlider, skipEngine) {
    state.beatDepth = Math.round(clamp(state.beatDepth, MIN_BEAT_DEPTH, MAX_BEAT_DEPTH));
    if (state.profiles[state.timbre]) {
      state.profiles[state.timbre].beatDepth = state.beatDepth;
    }
    if (!skipEngine) {
      engine.setBeatDepth(state.beatDepth / 100);
    }
    if (dom.beatDepthValue) {
      dom.beatDepthValue.textContent = state.beatDepth === 0 ? '0% · 비활성' : state.beatDepth + '%';
    }
    if (syncSlider !== false && dom.beatDepthSlider) {
      dom.beatDepthSlider.value = String(state.beatDepth);
    }
    setSliderFill(dom.beatDepthSlider, MIN_BEAT_DEPTH, MAX_BEAT_DEPTH, state.beatDepth);
    if (dom.beatDepthSlider && dom.beatDepthValue) {
      dom.beatDepthSlider.setAttribute('aria-valuetext', dom.beatDepthValue.textContent);
    }
    syncBeatStatusUI();
  }

  function applyBodySize(syncSlider, skipEngine) {
    var key = state.timbre;
    var meta = BODY_SIZE_META[key] || BODY_SIZE_META.fork;
    var profile = state.profiles[key];
    var raw = profile ? Number(profile.bodySize) : BODY_SIZE_CENTER;
    var val = Number.isFinite(raw) ? Math.round(clamp(raw, 0, 100)) : BODY_SIZE_CENTER;
    if (profile) {
      profile.bodySize = val;
    }

    if (!skipEngine) {
      engine.setBodySize(key, (val - BODY_SIZE_CENTER) / BODY_SIZE_CENTER);
    }

    if (dom.bodySizeValue) {
      if (val === BODY_SIZE_CENTER) {
        dom.bodySizeValue.textContent = '표준 · 자동';
      } else if (val < BODY_SIZE_CENTER) {
        dom.bodySizeValue.textContent = meta.lowShort + ' · ' + val + '%';
      } else {
        dom.bodySizeValue.textContent = meta.highShort + ' · ' + val + '%';
      }
    }

    if (dom.bodyTickLow) {
      dom.bodyTickLow.textContent = meta.lowShort;
    }
    if (dom.bodyTickHigh) {
      dom.bodyTickHigh.textContent = meta.highShort;
    }

    var presetTexts = [meta.low, meta.mid, meta.high];
    for (var i = 0; i < dom.bodySizeBtns.length; i++) {
      var btn = dom.bodySizeBtns[i];
      if (presetTexts[i]) {
        btn.textContent = presetTexts[i];
      }
      var btnVal = Number(btn.getAttribute('data-body-val'));
      var active = btnVal === val;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    if (dom.bodySizeSlider) {
      if (syncSlider !== false) {
        dom.bodySizeSlider.value = String(val);
      }
      setSliderFill(dom.bodySizeSlider, 0, 100, val);
      if (dom.bodySizeValue) {
        dom.bodySizeSlider.setAttribute('aria-valuetext', dom.bodySizeValue.textContent);
      }
    }
  }

  function setIntervalSeconds(nextSec, opts) {
    var options = opts || {};
    var clamped = Math.round(clamp(nextSec, MIN_INTERVAL, MAX_INTERVAL));
    state.intervalSeconds = clamped;
    if (state.profiles[state.timbre]) {
      state.profiles[state.timbre].intervalSeconds = clamped;
    }

    if (dom.intervalSlider) {
      if (options.source !== 'slider') {
        dom.intervalSlider.value = String(clamped);
      }
      setSliderFill(dom.intervalSlider, MIN_INTERVAL, MAX_INTERVAL, clamped);
      dom.intervalSlider.setAttribute('aria-valuetext', clamped + '초');
    }

    if (dom.intervalInput && options.source !== 'input-typing') {
      dom.intervalInput.value = String(clamped);
    }

    dom.intervalPills.forEach(function (item) {
      var pillSec = Number(item.getAttribute('data-interval'));
      var active = pillSec === clamped;
      item.classList.toggle('is-active', active);
      item.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    dom.intervalNudgeBtns.forEach(function (btn) {
      var delta = Number(btn.getAttribute('data-interval-delta'));
      btn.disabled = (delta < 0 && clamped <= MIN_INTERVAL) || (delta > 0 && clamped >= MAX_INTERVAL);
    });

    if (state.intervalActive) {
      if (options.source === 'slider' || options.source === 'input-typing' || options.source === 'nudge') {
        state.intervalRemaining = Math.min(state.intervalRemaining, state.intervalSeconds);
        state.intervalNextAt = Math.min(state.intervalNextAt, getNowMs() + state.intervalSeconds * 1000);
      } else {
        state.intervalRemaining = state.intervalSeconds;
        state.intervalNextAt = getNowMs() + state.intervalSeconds * 1000;
      }
    } else {
      state.intervalRemaining = state.intervalSeconds;
    }

    updateTriggerUI();
    if (options.source !== 'init') {
      scheduleSaveSettings();
    }
    notifyNativeBridge(false);
  }

  function commitIntervalInput() {
    if (!dom.intervalInput) {
      return;
    }
    var raw = dom.intervalInput.value.trim();
    var parsed = Number(raw);
    if (raw === '' || !Number.isFinite(parsed)) {
      dom.intervalInput.value = String(state.intervalSeconds);
      return;
    }
    setIntervalSeconds(parsed, { source: 'input-commit' });
  }

  function commitDirectInput(triggerPlay) {
    var raw = dom.freqInput.value.trim();
    var parsed = Number(raw);

    if (raw === '' || !Number.isFinite(parsed)) {
      dom.freqInput.value = state.freq.toFixed(1);
      showHelperMessage(DEFAULT_HELPER_TEXT, false);
      return;
    }

    var clamped = clampFreq(parsed);
    if (clamped !== round1(parsed)) {
      showHelperMessage(
        '입력 범위(' + MIN_FREQ + ' ~ ' + MAX_FREQ + ' Hz)에 맞춰 ' + clamped.toFixed(1) + ' Hz로 조정되었습니다.',
        false
      );
    } else {
      showHelperMessage(DEFAULT_HELPER_TEXT, false);
    }

    setFrequency(clamped, {
      source: 'input-commit',
      playPreview: Boolean(triggerPlay)
    });
  }

  // Event listeners
  dom.timbreBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      setTimbre(btn.getAttribute('data-timbre'));
    });
  });

  dom.triggerBtn.addEventListener('click', handleMainTrigger);

  dom.stopAllBtn.addEventListener('click', stopEverything);

  dom.modeBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      setPlaybackMode(btn.getAttribute('data-mode'));
    });
  });

  dom.intervalPills.forEach(function (pill) {
    pill.addEventListener('click', function () {
      var seconds = Number(pill.getAttribute('data-interval'));
      setIntervalSeconds(seconds, { source: 'pill' });
    });
  });

  dom.intervalNudgeBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var delta = Number(btn.getAttribute('data-interval-delta'));
      setIntervalSeconds(state.intervalSeconds + delta, { source: 'nudge' });
    });
  });

  if (dom.intervalSlider) {
    dom.intervalSlider.addEventListener('input', function () {
      var seconds = Number(dom.intervalSlider.value);
      setIntervalSeconds(seconds, { source: 'slider' });
    });
  }

  if (dom.intervalInput) {
    dom.intervalInput.addEventListener('input', function () {
      var raw = dom.intervalInput.value.trim();
      if (raw === '') {
        return;
      }
      var parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= MIN_INTERVAL && parsed <= MAX_INTERVAL) {
        setIntervalSeconds(parsed, { source: 'input-typing' });
      }
    });

    dom.intervalInput.addEventListener('change', commitIntervalInput);
    dom.intervalInput.addEventListener('blur', commitIntervalInput);
    dom.intervalInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitIntervalInput();
      }
    });
  }

  dom.presetBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var freq = Number(btn.getAttribute('data-freq'));
      showHelperMessage(DEFAULT_HELPER_TEXT, false);
      setFrequency(freq, { source: 'preset', playPreview: true });
    });
  });

  dom.freqSlider.addEventListener('input', function () {
    var pos = Number(dom.freqSlider.value);
    var freq = sliderToFreq(pos);
    showHelperMessage(DEFAULT_HELPER_TEXT, false);
    setFrequency(freq, { source: 'slider', playPreview: false, explicitPos: pos });
  });

  dom.freqInput.addEventListener('input', function () {
    var raw = dom.freqInput.value.trim();
    if (raw === '') {
      showHelperMessage(DEFAULT_HELPER_TEXT, false);
      return;
    }
    var parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      showHelperMessage('숫자만 입력할 수 있습니다.', true);
      return;
    }
    if (parsed < MIN_FREQ || parsed > MAX_FREQ) {
      showHelperMessage(
        MIN_FREQ + ' ~ ' + MAX_FREQ + ' Hz 사이의 값을 입력해 주세요 (확정 시 자동 보정).',
        true
      );
      return;
    }
    showHelperMessage(DEFAULT_HELPER_TEXT, false);
    setFrequency(parsed, { source: 'input-typing', playPreview: false });
  });

  dom.freqInput.addEventListener('change', function () {
    commitDirectInput(false);
  });

  dom.freqInput.addEventListener('blur', function () {
    commitDirectInput(false);
  });

  dom.freqInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitDirectInput(state.mode === 'strike');
    }
  });

  dom.nudgeBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var delta = Number(btn.getAttribute('data-delta'));
      showHelperMessage(DEFAULT_HELPER_TEXT, false);
      setFrequency(state.freq + delta, { source: 'nudge', playPreview: false });
    });
  });

  dom.volumeSlider.addEventListener('input', function () {
    state.volume = Number(dom.volumeSlider.value);
    if (state.volume > 0 && state.muted) {
      state.muted = false;
    }
    applyVolume(false);
    scheduleSaveSettings();
  });

  dom.muteBtn.addEventListener('click', function () {
    state.muted = !state.muted;
    applyVolume();
    scheduleSaveSettings();
  });

  dom.decaySlider.addEventListener('input', function () {
    state.decay = Math.round(clamp(Number(dom.decaySlider.value), MIN_DECAY, MAX_DECAY));
    applyDecay(false);
    scheduleSaveSettings();
  });

  dom.forceSlider.addEventListener('input', function () {
    var pos = Number(dom.forceSlider.value);
    state.strikeForce = sliderToForce(pos);
    applyStrikeForce(false, pos);
    scheduleSaveSettings();
  });

  if (dom.beatRateSlider) {
    dom.beatRateSlider.addEventListener('input', function () {
      state.beatRate = roundBeatRate(Number(dom.beatRateSlider.value));
      applyBeatRate(false);
      scheduleSaveSettings();
    });
  }

  if (dom.beatDepthSlider) {
    dom.beatDepthSlider.addEventListener('input', function () {
      state.beatDepth = Math.round(clamp(Number(dom.beatDepthSlider.value), MIN_BEAT_DEPTH, MAX_BEAT_DEPTH));
      applyBeatDepth(false);
      scheduleSaveSettings();
    });
  }

  dom.beatPresetBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var nextRate = Number(btn.getAttribute('data-beat-rate'));
      var nextDepth = Number(btn.getAttribute('data-beat-depth'));
      if (!Number.isFinite(nextRate) || !Number.isFinite(nextDepth)) {
        return;
      }
      state.beatRate = roundBeatRate(nextRate);
      state.beatDepth = Math.round(clamp(nextDepth, MIN_BEAT_DEPTH, MAX_BEAT_DEPTH));
      applyBeatRate(true, false, true);
      applyBeatDepth(true);
      scheduleSaveSettings();
      announce(btn.textContent.trim() + ' 맥놀이 설정을 적용했습니다.');
    });
  });

  dom.bodySizeBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var val = Math.round(clamp(Number(btn.getAttribute('data-body-val')), 0, 100));
      state.profiles[state.timbre].bodySize = val;
      applyBodySize(true);
      scheduleSaveSettings();
    });
  });

  if (dom.bodySizeSlider) {
    dom.bodySizeSlider.addEventListener('input', function () {
      var rawVal = Math.round(clamp(Number(dom.bodySizeSlider.value), 0, 100));
      var nextVal = rawVal;
      var didSnap = false;
      if (Math.abs(rawVal - BODY_SIZE_CENTER) <= BODY_SIZE_SNAP_TOL) {
        nextVal = BODY_SIZE_CENTER;
        didSnap = rawVal !== BODY_SIZE_CENTER;
      }
      var prevVal = state.profiles[state.timbre].bodySize;
      state.profiles[state.timbre].bodySize = nextVal;
      applyBodySize(didSnap);
      if (didSnap && prevVal !== BODY_SIZE_CENTER) {
        announce('기물 체적을 표준으로 맞췄습니다.');
      }
      scheduleSaveSettings();
    });

    dom.bodySizeSlider.addEventListener('keydown', function (e) {
      var current = state.profiles[state.timbre].bodySize;
      if (current !== BODY_SIZE_CENTER) {
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        e.preventDefault();
        state.profiles[state.timbre].bodySize = BODY_SIZE_CENTER - BODY_SIZE_SNAP_TOL - 1;
        applyBodySize(true);
        scheduleSaveSettings();
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        e.preventDefault();
        state.profiles[state.timbre].bodySize = BODY_SIZE_CENTER + BODY_SIZE_SNAP_TOL + 1;
        applyBodySize(true);
        scheduleSaveSettings();
      }
    });
  }

  document.addEventListener('keydown', function (e) {
    var active = document.activeElement;
    var tag = active ? active.tagName : '';

    if (e.key === 'Escape') {
      stopEverything();
      return;
    }

    if (
      e.code === 'Space' &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      !e.shiftKey &&
      tag !== 'INPUT' &&
      tag !== 'TEXTAREA' &&
      tag !== 'SELECT' &&
      tag !== 'BUTTON'
    ) {
      e.preventDefault();
      if (!e.repeat) {
        handleMainTrigger();
      }
    }
  });

  // Visualizers (Demand-Driven, Reflow-Free Orb Ripples + Live Time-Domain Waveform)
  function setLoopStateAttr(nextState) {
    if (dom.waveformCanvas) {
      dom.waveformCanvas.dataset.loopState = nextState;
    }
  }

  function resizeCanvasEl(canvas, metrics) {
    if (!canvas) {
      return false;
    }
    var rect = canvas.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    var cssWidth = Math.max(1, rect.width);
    var cssHeight = Math.max(1, rect.height);
    var width = Math.max(1, Math.round(cssWidth * dpr));
    var height = Math.max(1, Math.round(cssHeight * dpr));
    var changed =
      metrics.cssWidth !== cssWidth ||
      metrics.cssHeight !== cssHeight ||
      metrics.dpr !== dpr ||
      canvas.width !== width ||
      canvas.height !== height;
    metrics.cssWidth = cssWidth;
    metrics.cssHeight = cssHeight;
    metrics.dpr = dpr;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    return changed;
  }

  function resizeAllCanvases(forceRedraw) {
    var changedRipple = resizeCanvasEl(dom.rippleCanvas, rippleMetrics);
    var changedWave = resizeCanvasEl(dom.waveformCanvas, waveformMetrics);
    if (rafId === null && (changedRipple || changedWave || forceRedraw === true)) {
      drawRestingVisuals();
    }
  }

  function scheduleCanvasResize() {
    if (resizeRafId !== null) {
      return;
    }
    resizeRafId = window.requestAnimationFrame(function () {
      resizeRafId = null;
      resizeAllCanvases(false);
    });
  }

  function drawOrbRipples(timestamp, accentRgb, energy, dtFactor) {
    if (!rippleCtx) {
      return;
    }
    var cssWidth = rippleMetrics.cssWidth;
    var cssHeight = rippleMetrics.cssHeight;
    var dpr = rippleMetrics.dpr;

    rippleCtx.save();
    rippleCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    rippleCtx.clearRect(0, 0, cssWidth, cssHeight);

    var cx = cssWidth / 2;
    var cy = cssHeight / 2;
    var minDim = Math.min(cssWidth, cssHeight);
    var baseR = minDim * 0.355;
    var maxR = minDim * 0.49;

    if (!reducedMotionQuery.matches) {
      if ((state.sustainActive || energy > 0.004) && timestamp - state.lastBreathSpawn > 950) {
        state.lastBreathSpawn = timestamp;
        ripples.push({
          startRadius: baseR,
          radius: baseR,
          maxRadius: maxR,
          alpha: 0.14 + energy * 0.26,
          speed: 0.34,
          lineWidth: 1.2
        });
      }

      if (energy > 0.004 || state.sustainActive) {
        var breathRadius = baseR + 2 + energy * 10;
        var breathAlpha = Math.min(0.45, 0.08 + energy * 0.42);
        rippleCtx.beginPath();
        rippleCtx.arc(cx, cy, breathRadius, 0, Math.PI * 2);
        rippleCtx.strokeStyle = 'rgba(' + accentRgb + ', ' + breathAlpha.toFixed(3) + ')';
        rippleCtx.lineWidth = 1.8;
        rippleCtx.stroke();
      }

      for (var i = ripples.length - 1; i >= 0; i--) {
        var r = ripples[i];
        r.radius += r.speed * dtFactor;
        r.maxRadius = maxR;
        var progress = (r.radius - r.startRadius) / Math.max(1, maxR - r.startRadius);
        var currentAlpha = r.alpha * Math.max(0, 1 - progress);

        if (r.radius >= maxR || currentAlpha <= 0.005) {
          ripples.splice(i, 1);
          continue;
        }

        rippleCtx.beginPath();
        rippleCtx.arc(cx, cy, r.radius, 0, Math.PI * 2);
        rippleCtx.strokeStyle = 'rgba(' + accentRgb + ', ' + currentAlpha.toFixed(3) + ')';
        rippleCtx.lineWidth = r.lineWidth;
        rippleCtx.stroke();
      }
    }

    rippleCtx.restore();
  }

  function drawLiveWaveform(accentRgb, energy, hasAudio, dtFactor) {
    if (!waveformCtx) {
      return;
    }
    var cssWidth = waveformMetrics.cssWidth;
    var cssHeight = waveformMetrics.cssHeight;
    var dpr = waveformMetrics.dpr;
    var midY = cssHeight / 2;
    var dt = typeof dtFactor === 'number' ? dtFactor : 1;

    waveformCtx.save();
    waveformCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    waveformCtx.clearRect(0, 0, cssWidth, cssHeight);

    // Subtle reference center line
    waveformCtx.beginPath();
    waveformCtx.moveTo(0, midY);
    waveformCtx.lineTo(cssWidth, midY);
    waveformCtx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
    waveformCtx.lineWidth = 1;
    waveformCtx.stroke();

    if (reducedMotionQuery.matches) {
      if (energy > 0.004) {
        var barW = cssWidth * Math.min(1, energy);
        waveformCtx.fillStyle = 'rgba(' + accentRgb + ', 0.45)';
        waveformCtx.fillRect((cssWidth - barW) / 2, midY - 2, barW, 4);
      }
      waveformCtx.restore();
      return;
    }

    if (!hasAudio) {
      waveformDisplayPeak = 0.46;
      waveformCtx.restore();
      return;
    }

    // Track smooth peak-hold auto-ranging envelope so loud strikes stay inside view without pumping slow beating
    var bufLen = waveformBuffer.length;
    var framePeak = 0;
    for (var p = 0; p < bufLen; p++) {
      var ap = Math.abs(waveformBuffer[p]);
      if (ap > framePeak) {
        framePeak = ap;
      }
    }
    if (framePeak > waveformDisplayPeak) {
      waveformDisplayPeak = framePeak;
    } else {
      waveformDisplayPeak = Math.max(
        0.46,
        waveformDisplayPeak - (waveformDisplayPeak - 0.46) * Math.min(1, 0.008 * dt)
      );
    }

    // Schmitt-trigger rising zero-crossing with extended search window & sub-sample interpolation
    var windowSamples = 768;
    var searchLimit = Math.max(1, bufLen - windowSamples - 1);
    var armLevel = -Math.max(0.004, framePeak * 0.35);
    var armed = false;
    var triggerIdx = -1;
    var triggerFrac = 0;
    for (var k = 1; k < searchLimit; k++) {
      var prev = waveformBuffer[k - 1];
      var curr = waveformBuffer[k];
      if (!armed && prev <= armLevel) {
        armed = true;
      }
      if (armed && prev < 0 && curr >= 0) {
        triggerIdx = k;
        triggerFrac = -prev / Math.max(1e-7, curr - prev);
        break;
      }
    }
    if (triggerIdx < 0) {
      for (var k2 = 1; k2 < searchLimit; k2++) {
        var prev2 = waveformBuffer[k2 - 1];
        var curr2 = waveformBuffer[k2];
        if (prev2 < 0 && curr2 >= 0) {
          triggerIdx = k2;
          triggerFrac = -prev2 / Math.max(1e-7, curr2 - prev2);
          break;
        }
      }
    }
    if (triggerIdx < 0) {
      triggerIdx = 0;
      triggerFrac = 0;
    }

    var maxY = cssHeight * 0.44;
    var ampScale = (maxY * 0.90) / Math.max(0.46, waveformDisplayPeak);
    var softKneeY = maxY * 0.92;
    var invSpan = cssWidth / Math.max(1, windowSamples - 1);

    // Draw every sample (step = 1) to prevent decimation aliasing on mobile screens
    waveformCtx.beginPath();
    var first = true;
    for (var i = 0; i < windowSamples; i++) {
      var sIdx = triggerIdx + i;
      var sample = (sIdx > 0 && sIdx < bufLen)
        ? waveformBuffer[sIdx - 1] + (waveformBuffer[sIdx] - waveformBuffer[sIdx - 1]) * triggerFrac
        : waveformBuffer[Math.min(bufLen - 1, sIdx)];
      var x = i * invSpan;
      var yOffset = sample * ampScale;
      if (Math.abs(yOffset) > softKneeY) {
        var z = clamp(yOffset / maxY, -6, 6);
        var e2z = Math.exp(2 * z);
        yOffset = maxY * ((e2z - 1) / (e2z + 1));
      }
      var y = midY - yOffset;
      if (first) {
        waveformCtx.moveTo(x, y);
        first = false;
      } else {
        waveformCtx.lineTo(x, y);
      }
    }

    var waveOpacity = Math.min(0.95, 0.35 + energy * 1.4);

    // Outer glow stroke
    waveformCtx.strokeStyle = 'rgba(' + accentRgb + ', ' + (waveOpacity * 0.24).toFixed(3) + ')';
    waveformCtx.lineWidth = 5;
    waveformCtx.lineJoin = 'round';
    waveformCtx.lineCap = 'round';
    waveformCtx.stroke();

    // Crisp core stroke
    waveformCtx.strokeStyle = 'rgba(' + accentRgb + ', ' + waveOpacity.toFixed(3) + ')';
    waveformCtx.lineWidth = 1.75;
    waveformCtx.stroke();

    waveformCtx.restore();
  }

  function drawRestingVisuals() {
    if (rippleCtx) {
      rippleCtx.save();
      rippleCtx.setTransform(rippleMetrics.dpr, 0, 0, rippleMetrics.dpr, 0, 0);
      rippleCtx.clearRect(0, 0, rippleMetrics.cssWidth, rippleMetrics.cssHeight);
      rippleCtx.restore();
    }
    drawLiveWaveform(cachedAccentRgb, 0, false, 1);
  }

  function stopVisualLoop() {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    lastFrameTime = 0;
    idleFrames = 0;
    setLoopStateAttr('idle');
  }

  function ensureVisualLoop() {
    if (!isVisualUiVisible() || rafId !== null) {
      return;
    }
    idleFrames = 0;
    lastFrameTime = 0;
    setLoopStateAttr('active');
    rafId = window.requestAnimationFrame(renderVisuals);
  }

  function renderVisuals(timestamp) {
    rafId = null;
    if (!isVisualUiVisible()) {
      lastFrameTime = 0;
      setLoopStateAttr('idle');
      return;
    }

    var dtFactor = 1;
    if (lastFrameTime > 0) {
      dtFactor = clamp((timestamp - lastFrameTime) / 16.6667, 0.25, 3);
    }
    lastFrameTime = timestamp;

    var sample = engine.sampleAnalyser(waveformBuffer);

    drawOrbRipples(timestamp, cachedAccentRgb, sample.energy, dtFactor);
    drawLiveWaveform(cachedAccentRgb, sample.energy, sample.hasAudio, dtFactor);

    var isBusy =
      state.sustainActive ||
      state.intervalActive ||
      engine.hasActiveAudio() ||
      ripples.length > 0 ||
      sample.energy > 0.002;

    if (isBusy) {
      idleFrames = 0;
      rafId = window.requestAnimationFrame(renderVisuals);
    } else {
      idleFrames += 1;
      if (idleFrames >= 12) {
        drawRestingVisuals();
        lastFrameTime = 0;
        idleFrames = 0;
        setLoopStateAttr('idle');
      } else {
        rafId = window.requestAnimationFrame(renderVisuals);
      }
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      saveSettingsNow();
      stopVisualLoop();
      return;
    }
    if (state.sustainActive || state.intervalActive) {
      var resumed = engine.resumeIfNeeded();
      syncWakeLock();
      ensureVisualLoop();
      if (state.intervalActive) {
        resumed.then(function () {
          if (state.intervalActive && !document.hidden) {
            tickIntervalLoop();
          }
        });
      }
    }
  });

  window.addEventListener('pageshow', function (event) {
    if (event && event.persisted) {
      setFrequency(state.freq, { source: 'init', playPreview: false });
      setIntervalSeconds(state.intervalSeconds, { source: 'init' });
      applyVolume(true);
      applyDecay(true);
      applyStrikeForce(true);
      applyBeatRate(true);
      applyBeatDepth(true);
      applyBodySize(true);
    }
  });

  window.addEventListener('pagehide', function () {
    saveSettingsNow();
    if (!window.AndroidNativeBridge) {
      engine.setKeepAlive(false);
    }
    releaseWakeLock();
  });

  window.__meditationApp = {
    playFromNotification: function () {
      if (state.mode === 'sustain') {
        if (!state.sustainActive) {
          startSustainMode();
        }
      } else if (state.mode === 'interval') {
        if (!state.intervalActive) {
          startIntervalLoop();
        }
      }
      notifyNativeBridge(true);
    },
    gentleStopFromNotification: function () {
      stopEverything();
      notifyNativeBridge(true);
    },
    forceShutdown: function () {
      clearNativeAudioMonitor();
      state.stoppingAll = false;
      sustainActionId += 1;
      state.sustainActive = false;
      stopIntervalLoop();
      releaseWakeLock();
      saveSettingsNow();
      engine.shutdown();
      stopVisualLoop();
      updateTriggerUI();
    },
    setUiVisible: function (visible) {
      nativeUiVisible = Boolean(visible);
      if (!nativeUiVisible) {
        saveSettingsNow();
        stopVisualLoop();
        return;
      }
      if (state.sustainActive || state.intervalActive || engine.hasActiveAudio()) {
        var resumed = engine.resumeIfNeeded();
        syncWakeLock();
        ensureVisualLoop();
        if (state.intervalActive) {
          resumed.then(function () {
            if (state.intervalActive && isVisualUiVisible()) {
              tickIntervalLoop();
            }
          });
        }
      }
    },
    tickIntervalFromNative: function () {
      if (state.intervalActive) {
        tickIntervalLoop();
      }
    },
    requestStateSync: function () {
      notifyNativeBridge(true);
    }
  };

  // Initial sync (restore saved preferences without auto-playing sound)
  loadSavedSettings();
  ['fork', 'bowl', 'bell'].forEach(function (tKey) {
    engine.setBodySize(tKey, (state.profiles[tKey].bodySize - BODY_SIZE_CENTER) / BODY_SIZE_CENTER);
  });
  setTimbre(state.timbre, { silent: true });
  syncFreqScaleTicks();
  setFrequency(state.freq, { source: 'init', playPreview: false });
  applyVolume(true);
  resizeAllCanvases(true);
  setLoopStateAttr('idle');
  isInitializing = false;
  notifyNativeBridge(true);

  window.addEventListener('resize', scheduleCanvasResize);
  window.addEventListener('orientationchange', scheduleCanvasResize);
  if (typeof window.ResizeObserver === 'function') {
    var canvasObserver = new window.ResizeObserver(scheduleCanvasResize);
    if (dom.rippleCanvas) {
      canvasObserver.observe(dom.rippleCanvas);
    }
    if (dom.waveformCanvas) {
      canvasObserver.observe(dom.waveformCanvas);
    }
  }
})();
