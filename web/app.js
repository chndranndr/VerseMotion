const form = document.querySelector("#render-form");
const button = document.querySelector("#render-button");
const previewButton = document.querySelector("#preview-button");
const statusText = document.querySelector("#status-text");
const progressValue = document.querySelector("#progress-value");
const progressFill = document.querySelector("#progress-fill");
const preview = document.querySelector(".preview");
const previewImage = document.querySelector("#preview-image");
const previewVideo = document.querySelector("#preview-video");
const overlayOpacity = document.querySelector("#overlay-opacity");
const overlayOpacityValue = document.querySelector("#overlay-opacity-value");
const lyricFontScale = document.querySelector("#lyric-font-scale");
const lyricFontScaleValue = document.querySelector("#lyric-font-scale-value");
const lyricGap = document.querySelector("#lyric-gap");
const lyricGapValue = document.querySelector("#lyric-gap-value");
const lyricOffset = document.querySelector("#lyric-offset");
const lyricOffsetValue = document.querySelector("#lyric-offset-value");
const presetSelect = document.querySelector("#preset-select");
const presetName = document.querySelector("#preset-name");
const loadPresetButton = document.querySelector("#load-preset-button");
const savePresetButton = document.querySelector("#save-preset-button");
const backgroundDarken = document.querySelector("#background-darken");
const backgroundDarkenValue = document.querySelector("#background-darken-value");
const backgroundBlur = document.querySelector("#background-blur");
const backgroundBlurValue = document.querySelector("#background-blur-value");
const backgroundZoom = document.querySelector("#background-zoom");
const backgroundZoomValue = document.querySelector("#background-zoom-value");
const vignetteStrength = document.querySelector("#vignette-strength");
const vignetteStrengthValue = document.querySelector("#vignette-strength-value");
const sourceModeInputs = document.querySelectorAll("input[name='sourceMode']");
const videoField = document.querySelector("#video-field");
const imageField = document.querySelector("#image-field");
const audioField = document.querySelector("#audio-field");
const videoInput = document.querySelector("#video-input");
const imageInput = document.querySelector("#image-input");
const audioInput = document.querySelector("#audio-input");

let pollTimer = null;
let presets = [];

const setProgress = (progress, message) => {
  const value = Math.max(0, Math.min(100, Number(progress) || 0));
  progressFill.style.width = `${value}%`;
  progressValue.textContent = `${value}%`;
  statusText.textContent = message;
};

overlayOpacity.addEventListener("input", () => {
  overlayOpacityValue.textContent = `${overlayOpacity.value}%`;
});

lyricFontScale.addEventListener("input", () => {
  lyricFontScaleValue.textContent = `${lyricFontScale.value}%`;
});

lyricGap.addEventListener("input", () => {
  lyricGapValue.textContent = `${lyricGap.value}s`;
});

lyricOffset.addEventListener("input", () => {
  lyricOffsetValue.textContent = `${Number(lyricOffset.value).toFixed(1)}s`;
});

backgroundDarken.addEventListener("input", () => {
  backgroundDarkenValue.textContent = `${backgroundDarken.value}%`;
});

backgroundBlur.addEventListener("input", () => {
  backgroundBlurValue.textContent = `${backgroundBlur.value}px`;
});

backgroundZoom.addEventListener("input", () => {
  backgroundZoomValue.textContent = `${backgroundZoom.value}%`;
});

vignetteStrength.addEventListener("input", () => {
  vignetteStrengthValue.textContent = `${vignetteStrength.value}%`;
});

const syncSourceMode = () => {
  const mode = form.elements.sourceMode.value;
  const imageMode = mode === "image";

  videoField.classList.toggle("is-hidden", imageMode);
  imageField.classList.toggle("is-hidden", !imageMode);
  audioField.classList.toggle("is-hidden", !imageMode);
  videoInput.required = !imageMode;
  imageInput.required = imageMode;
  audioInput.required = imageMode;
};

const buildRenderFormData = () => {
  const data = new FormData();
  const imageMode = form.elements.sourceMode.value === "image";
  const selectedStyles = form.querySelectorAll("input[name='styles']:checked");
  const selectedVisualizers = form.querySelectorAll("input[name='visualizers']:checked");
  const lrcInput = form.elements.lrc;

  data.set("sourceMode", imageMode ? "image" : "video");
  data.set("overlayOpacity", overlayOpacity.value);
  data.set("lyricFontScale", lyricFontScale.value);
  data.set("lyricGapHideSeconds", lyricGap.value);
  data.set("lyricOffsetSeconds", lyricOffset.value);
  [
    "aspectRatio",
    "resolution",
    "outputFps",
    "quality",
    "outputSlug",
    "imageFit",
    "backgroundDarken",
    "backgroundBlur",
    "backgroundZoom",
    "vignetteStrength",
  ].forEach((name) => {
    data.set(name, form.elements[name].value);
  });

  if (imageMode) {
    if (imageInput.files[0]) {
      data.set("image", imageInput.files[0]);
    }
    if (audioInput.files[0]) {
      data.set("audio", audioInput.files[0]);
    }
  } else if (videoInput.files[0]) {
    data.set("video", videoInput.files[0]);
  }

  if (lrcInput.files[0]) {
    data.set("lrc", lrcInput.files[0]);
  }

  selectedStyles.forEach((input) => data.append("styles", input.value));
  selectedVisualizers.forEach((input) => data.append("visualizers", input.value));

  return data;
};

const getSettings = () => ({
  styles: [...form.querySelectorAll("input[name='styles']:checked")].map((input) => input.value),
  visualizers: [...form.querySelectorAll("input[name='visualizers']:checked")].map((input) => input.value),
  overlayOpacity: overlayOpacity.value,
  lyricFontScale: lyricFontScale.value,
  lyricGapHideSeconds: lyricGap.value,
  lyricOffsetSeconds: lyricOffset.value,
  aspectRatio: form.elements.aspectRatio.value,
  resolution: form.elements.resolution.value,
  outputFps: form.elements.outputFps.value,
  quality: form.elements.quality.value,
  outputSlug: form.elements.outputSlug.value,
  imageFit: form.elements.imageFit.value,
  backgroundDarken: form.elements.backgroundDarken.value,
  backgroundBlur: form.elements.backgroundBlur.value,
  backgroundZoom: form.elements.backgroundZoom.value,
  vignetteStrength: form.elements.vignetteStrength.value,
});

const setCheckedGroup = (name, values) => {
  const selected = new Set(values || []);
  form.querySelectorAll(`input[name='${name}']`).forEach((input) => {
    input.checked = selected.has(input.value);
  });
};

const applySettings = (settings) => {
  setCheckedGroup("styles", settings.styles);
  setCheckedGroup("visualizers", settings.visualizers);

  Object.entries(settings).forEach(([key, value]) => {
    if (["styles", "visualizers"].includes(key) || !form.elements[key]) {
      return;
    }

    form.elements[key].value = value;
  });

  overlayOpacity.dispatchEvent(new Event("input"));
  lyricFontScale.dispatchEvent(new Event("input"));
  lyricGap.dispatchEvent(new Event("input"));
  lyricOffset.dispatchEvent(new Event("input"));
  backgroundDarken.dispatchEvent(new Event("input"));
  backgroundBlur.dispatchEvent(new Event("input"));
  backgroundZoom.dispatchEvent(new Event("input"));
  vignetteStrength.dispatchEvent(new Event("input"));
};

const loadPresets = async () => {
  const response = await fetch("/api/presets");
  const result = await response.json();

  if (!response.ok) {
    throw new Error(result.error || "Unable to load presets");
  }

  presets = result.presets;
  presetSelect.innerHTML = '<option value="">Custom settings</option>';
  presets.forEach((preset) => {
    const option = document.createElement("option");
    option.value = preset.id;
    option.textContent = preset.name;
    presetSelect.append(option);
  });
};

loadPresetButton.addEventListener("click", () => {
  const preset = presets.find((item) => item.id === presetSelect.value);
  if (!preset) {
    setProgress(0, "Choose a preset to load");
    return;
  }

  applySettings(preset.settings);
  setProgress(0, `Loaded preset: ${preset.name}`);
});

savePresetButton.addEventListener("click", async () => {
  const name = presetName.value.trim();
  if (!name) {
    setProgress(0, "Name the preset before saving");
    return;
  }

  try {
    const response = await fetch("/api/presets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, settings: getSettings() }),
    });
    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Unable to save preset");
    }

    await loadPresets();
    presetSelect.value = result.id;
    setProgress(0, `Saved preset: ${result.name}`);
  } catch (error) {
    setProgress(100, error instanceof Error ? error.message : "Unable to save preset");
  }
});

sourceModeInputs.forEach((input) => {
  input.addEventListener("change", syncSourceMode);
});
syncSourceMode();
void loadPresets().catch((error) => {
  setProgress(0, error.message);
});

const pollJob = async (jobId) => {
  const response = await fetch(`/api/jobs/${jobId}`);
  const job = await response.json();

  if (!response.ok) {
    throw new Error(job.error || "Unable to read render status");
  }

  setProgress(job.progress, job.message);

  if (job.status === "complete") {
    clearInterval(pollTimer);
    previewVideo.src = `${job.outputUrl}?t=${Date.now()}`;
    previewImage.removeAttribute("src");
    preview.classList.remove("has-image");
    preview.classList.add("has-video");
    button.disabled = false;
    previewButton.disabled = false;
    return;
  }

  if (job.status === "failed") {
    clearInterval(pollTimer);
    button.disabled = false;
    previewButton.disabled = false;
  }
};

previewButton.addEventListener("click", async () => {
  clearInterval(pollTimer);
  preview.classList.remove("has-video", "has-image");
  previewImage.removeAttribute("src");
  previewVideo.removeAttribute("src");
  button.disabled = true;
  previewButton.disabled = true;
  setProgress(2, "Rendering preview frame");

  try {
    const data = buildRenderFormData();
    const response = await fetch("/api/preview", {
      method: "POST",
      body: data,
    });
    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Preview request failed");
    }

    previewImage.src = `${result.previewUrl}?t=${Date.now()}`;
    preview.classList.add("has-image");
    setProgress(100, `Preview frame ready at frame ${result.frame}`);
  } catch (error) {
    setProgress(100, error instanceof Error ? error.message : "Preview failed");
  } finally {
    button.disabled = false;
    previewButton.disabled = false;
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearInterval(pollTimer);
  preview.classList.remove("has-video", "has-image");
  previewImage.removeAttribute("src");
  previewVideo.removeAttribute("src");
  button.disabled = true;
  previewButton.disabled = true;
  setProgress(2, "Uploading inputs");

  try {
    const data = buildRenderFormData();
    const response = await fetch("/api/render", {
      method: "POST",
      body: data,
    });
    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Render request failed");
    }

    setProgress(4, "Queued render");
    pollTimer = setInterval(() => {
      void pollJob(result.jobId).catch((error) => {
        clearInterval(pollTimer);
        button.disabled = false;
        setProgress(100, error.message);
      });
    }, 1500);
    await pollJob(result.jobId);
  } catch (error) {
    button.disabled = false;
    previewButton.disabled = false;
    setProgress(100, error instanceof Error ? error.message : "Render failed");
  }
});
