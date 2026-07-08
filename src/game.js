(() => {
  const ATLAS = window.PoprobuiAtlas;
  const W = ATLAS?.canvas?.width || 1569;
  const H = ATLAS?.canvas?.height || 1002;
  const canvas = document.getElementById("game");
  const ctx = canvas.getContext("2d", { alpha: false });

  const lanes = {
    lt: {
      pose: "pose_lt",
      steps: [
        { x: 466, y: 252, scale: 1 },
        { x: 506, y: 296, scale: 1.02 },
        { x: 548, y: 345, scale: 1.04 }
      ]
    },
    lb: {
      pose: "pose_lb",
      steps: [
        { x: 470, y: 552, scale: 0.98 },
        { x: 471, y: 606, scale: 1.02 },
        { x: 471, y: 661, scale: 1.06 }
      ]
    },
    rt: {
      pose: "pose_rt",
      steps: [
        { x: 1105, y: 255, scale: 1 },
        { x: 1071, y: 297, scale: 1.02 },
        { x: 1034, y: 344, scale: 1.04 }
      ]
    },
    rb: {
      pose: "pose_rb",
      steps: [
        { x: 1094, y: 552, scale: 0.98 },
        { x: 1094, y: 607, scale: 1.02 },
        { x: 1093, y: 663, scale: 1.06 }
      ]
    }
  };

  const laneIds = Object.keys(lanes);
  const staticSprites = ["pump_lt", "pump_lb", "pump_rt", "pump_rb", "ground"];
  const poseSprites = laneIds.map((id) => lanes[id].pose);
  const controls = Array.from(document.querySelectorAll("[data-position]"));
  const modeButtons = Array.from(document.querySelectorAll("[data-mode]"));
  const images = {};
  const MISS_RECOVERY_TICKS = 4;
  const TICK_FREQUENCY = 3200;
  const TICK_DURATION = 0.035;
  const MISS_BEEP_FREQUENCY = 1450;
  const MISS_BEEP_DURATION = 0.04;
  const MISS_BEEP_GAP = 0.025;
  const MISS_BEEP_COUNT = 4;
  const SOUND_PATHS = {
    tick: "assets/generated/tick.wav",
    miss: "assets/generated/miss.wav"
  };
  const audio = {
    context: null,
    enabled: false,
    buffers: {},
    loading: {}
  };

  const state = {
    mode: "A",
    position: "lb",
    score: 0,
    misses: 0,
    drops: [],
    tickCarry: 0,
    recoveryTicks: 0,
    paused: false,
    gameOver: false,
    flashFrames: 0,
    ready: false,
    error: ""
  };

  function sprite(name) {
    return ATLAS.sprites[name];
  }

  function imagePath(name) {
    return `${ATLAS.spriteBase}/${sprite(name).file}`;
  }

  function loadImage(name) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        images[name] = img;
        resolve();
      };
      img.onerror = () => reject(new Error(`Failed to load ${imagePath(name)}`));
      img.src = imagePath(name);
    });
  }

  function reset(mode) {
    state.mode = mode;
    state.position = mode === "A" ? "lb" : "rt";
    state.score = 0;
    state.misses = 0;
    state.drops = [];
    state.tickCarry = 0;
    state.recoveryTicks = 0;
    state.paused = false;
    state.gameOver = false;
    state.flashFrames = 0;
    updateControls();
  }

  function tickInterval() {
    const base = state.mode === "B" ? 690 : 880;
    const pressure = Math.min(270, state.score * 5);
    return Math.max(360, base - pressure);
  }

  function maxDrops() {
    return state.mode === "B" ? 6 : 4;
  }

  function spawnChance() {
    return state.mode === "B" ? 0.82 : 0.58;
  }

  function laneHasFreshDrop(id) {
    return state.drops.some((drop) => drop.lane === id && drop.step === 0);
  }

  function spawnDrop() {
    if (state.drops.length >= maxDrops() || Math.random() > spawnChance()) {
      return;
    }

    const available = laneIds.filter((id) => !laneHasFreshDrop(id));
    if (!available.length) {
      return;
    }

    const lane = available[Math.floor(Math.random() * available.length)];
    state.drops.push({ lane, step: 0 });
  }

  function ensureAudio() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) {
      return;
    }

    if (!audio.context) {
      audio.context = new AudioContext();
    }

    audio.enabled = true;
    if (audio.context.state === "suspended") {
      audio.context.resume();
    }

    Object.keys(SOUND_PATHS).forEach(loadSoundBuffer);
  }

  function loadSoundBuffer(name) {
    if (!window.fetch || !audio.context || audio.buffers[name] || audio.loading[name]) {
      return;
    }

    audio.loading[name] = fetch(SOUND_PATHS[name])
      .then((response) => {
        if (!response.ok) {
          throw new Error(`Failed to load ${SOUND_PATHS[name]}`);
        }
        return response.arrayBuffer();
      })
      .then((arrayBuffer) => audio.context.decodeAudioData(arrayBuffer))
      .then((buffer) => {
        audio.buffers[name] = buffer;
      })
      .catch(() => {
        audio.buffers[name] = null;
      })
      .finally(() => {
        audio.loading[name] = null;
      });
  }

  function playSoundBuffer(name, volume) {
    if (!audio.enabled || !audio.context || !audio.buffers[name]) {
      return false;
    }

    const source = audio.context.createBufferSource();
    const gain = audio.context.createGain();
    source.buffer = audio.buffers[name];
    gain.gain.setValueAtTime(volume, audio.context.currentTime);
    source.connect(gain);
    gain.connect(audio.context.destination);
    source.start(audio.context.currentTime);
    return true;
  }

  function playBeep(startTime, frequency, duration, volume) {
    if (!audio.enabled || !audio.context) {
      return;
    }

    const oscillator = audio.context.createOscillator();
    const gain = audio.context.createGain();
    oscillator.type = "square";
    oscillator.frequency.setValueAtTime(frequency, startTime);
    gain.gain.setValueAtTime(volume, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
    oscillator.connect(gain);
    gain.connect(audio.context.destination);
    oscillator.start(startTime);
    oscillator.stop(startTime + duration);
  }

  function playTick() {
    if (!audio.enabled || !audio.context) {
      return;
    }

    if (playSoundBuffer("tick", 0.85)) {
      return;
    }

    playBeep(audio.context.currentTime, TICK_FREQUENCY, TICK_DURATION, 0.09);
  }

  function playMissSound() {
    if (!audio.enabled || !audio.context) {
      return;
    }

    if (playSoundBuffer("miss", 0.9)) {
      return;
    }

    const now = audio.context.currentTime;
    for (let i = 0; i < MISS_BEEP_COUNT; i += 1) {
      const offset = i * (MISS_BEEP_DURATION + MISS_BEEP_GAP);
      const frequency = MISS_BEEP_FREQUENCY - i % 2 * 180;
      playBeep(now + offset, frequency, MISS_BEEP_DURATION, 0.13);
    }
  }

  function advanceGame() {
    if (state.paused || state.gameOver) {
      return;
    }

    if (state.recoveryTicks > 0) {
      state.recoveryTicks -= 1;
      return;
    }

    const remaining = [];
    let missedThisTick = false;
    state.drops.forEach((drop) => {
      drop.step += 1;
      if (drop.step >= lanes[drop.lane].steps.length) {
        if (state.position === drop.lane) {
          state.score += state.mode === "B" ? 2 : 1;
        } else {
          state.misses += 1;
          missedThisTick = true;
          state.flashFrames = 8;
          if (state.misses >= 3) {
            state.gameOver = true;
          }
        }
      } else {
        remaining.push(drop);
      }
    });

    state.drops = state.gameOver ? [] : remaining;
    if (missedThisTick) {
      playMissSound();
      if (!state.gameOver) {
        state.recoveryTicks = MISS_RECOVERY_TICKS;
      }
      return;
    }

    playTick();
    spawnDrop();
  }

  function update(dtMs) {
    if (!state.ready || state.gameOver || state.paused) {
      return;
    }

    if (state.flashFrames > 0) {
      state.flashFrames -= 1;
    }

    state.tickCarry += dtMs;
    const interval = tickInterval();
    while (state.tickCarry >= interval) {
      state.tickCarry -= interval;
      advanceGame();
    }
  }

  function drawSprite(name, x = sprite(name).x, y = sprite(name).y, alpha = 1, scale = 1) {
    const img = images[name];
    if (!img) {
      return;
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, x, y, img.width * scale, img.height * scale);
    ctx.restore();
  }

  function drawCenteredSprite(name, x, y, alpha = 1, scale = 1) {
    const img = images[name];
    if (!img) {
      return;
    }
    drawSprite(name, x - img.width * scale / 2, y - img.height * scale / 2, alpha, scale);
  }

  function drawLcd() {
    ctx.fillStyle = "#aeb8a7";
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = "#eef5dd";
    ctx.fillRect(66, 70, 1437, 865);
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = "#151a15";
    ctx.lineWidth = 15;
    ctx.strokeRect(45, 48, 1478, 911);
    ctx.lineWidth = 5;
    ctx.strokeRect(63, 68, 1442, 869);
    ctx.restore();
  }

  function drawStaticLayer() {
    staticSprites.forEach((name) => drawSprite(name));
  }

  function drawInactiveSegments() {
    poseSprites.forEach((name) => drawSprite(name, sprite(name).x, sprite(name).y, 0.16));
    laneIds.forEach((id) => {
      lanes[id].steps.forEach((spot) => {
        drawCenteredSprite("drop", spot.x, spot.y, 0.14, spot.scale);
      });
    });
  }

  function drawDrops() {
    state.drops.forEach((drop) => {
      const spot = lanes[drop.lane].steps[drop.step];
      if (spot) {
        drawCenteredSprite("drop", spot.x, spot.y, 1, spot.scale);
      }
    });
  }

  function drawMisses() {
    for (let i = 0; i < 3; i += 1) {
      drawSprite("miss_can", 961 + i * 70, 104, i < state.misses ? 1 : 0.2);
    }
  }

  function drawScore() {
    ctx.save();
    ctx.fillStyle = "rgba(174, 184, 167, 0.82)";
    ctx.fillRect(642, 76, 285, 148);
    ctx.fillStyle = "#151a15";
    ctx.font = "900 112px Arial, Helvetica, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(state.score).slice(-4).padStart(3, "0"), 785, 150);
    ctx.restore();
  }

  function drawStateText() {
    if (!state.paused && !state.gameOver) {
      return;
    }

    ctx.save();
    ctx.fillStyle = "#151a15";
    ctx.globalAlpha = state.gameOver ? 0.92 : 0.58;
    ctx.font = "900 48px Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(state.gameOver ? "STOP" : "PAUSE", 785, 248);
    ctx.restore();
  }

  function drawFlash() {
    if (state.flashFrames <= 0) {
      return;
    }
    ctx.save();
    ctx.globalAlpha = state.flashFrames % 2 ? 0.14 : 0.05;
    ctx.fillStyle = "#151a15";
    ctx.fillRect(65, 69, 1438, 868);
    ctx.restore();
  }

  function drawLoading() {
    ctx.fillStyle = "#aeb8a7";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#151a15";
    ctx.font = "900 46px Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(state.error || "LOADING", W / 2, H / 2);
  }

  function draw() {
    if (!state.ready) {
      drawLoading();
      return;
    }

    drawLcd();
    drawInactiveSegments();
    drawStaticLayer();
    drawDrops();
    drawSprite(lanes[state.position].pose);
    drawMisses();
    drawScore();
    drawStateText();
    drawFlash();
  }

  function setPosition(id) {
    ensureAudio();
    state.position = id;
    updateControls();
    draw();
  }

  function updateControls() {
    controls.forEach((button) => {
      button.classList.toggle("is-active", button.dataset.position === state.position);
    });
    modeButtons.forEach((button) => {
      const mode = button.dataset.mode;
      const active = mode === state.mode && !state.paused || mode === "pause" && state.paused;
      button.classList.toggle("is-active", active);
    });
  }

  function bindControls() {
    controls.forEach((button) => {
      button.addEventListener("pointerdown", () => setPosition(button.dataset.position));
    });

    modeButtons.forEach((button) => {
      button.addEventListener("click", () => {
        ensureAudio();
        const mode = button.dataset.mode;
        if (mode === "pause") {
          state.paused = !state.paused;
        } else {
          reset(mode);
        }
        updateControls();
      });
    });

    window.addEventListener("keydown", (event) => {
      ensureAudio();
      const map = {
        q: "lt",
        a: "lb",
        o: "rt",
        l: "rb",
        ArrowLeft: state.position.endsWith("t") ? "lt" : "lb",
        ArrowRight: state.position.endsWith("t") ? "rt" : "rb",
        ArrowUp: state.position.startsWith("l") ? "lt" : "rt",
        ArrowDown: state.position.startsWith("l") ? "lb" : "rb"
      };
      const next = map[event.key];
      if (next) {
        event.preventDefault();
        setPosition(next);
      } else if (event.key === "1") {
        reset("A");
      } else if (event.key === "2") {
        reset("B");
      } else if (event.key === " ") {
        event.preventDefault();
        state.paused = !state.paused;
        updateControls();
      }
    });
  }

  async function init() {
    if (!ATLAS) {
      state.error = "ATLAS MISSING";
      draw();
      return;
    }

    try {
      await Promise.all(Object.keys(ATLAS.sprites).map(loadImage));
      state.ready = true;
      bindControls();
      reset("A");
    } catch (error) {
      state.error = error.message;
    }
    draw();
  }

  let last = performance.now();
  function frame(now) {
    const dt = Math.min(120, now - last);
    update(dt);
    draw();
    last = now;
    requestAnimationFrame(frame);
  }

  init();
  requestAnimationFrame(frame);
})();
