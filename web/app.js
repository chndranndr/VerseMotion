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
const lyricGap = document.querySelector("#lyric-gap");
const lyricGapValue = document.querySelector("#lyric-gap-value");
const sourceModeInputs = document.querySelectorAll("input[name='sourceMode']");
const videoField = document.querySelector("#video-field");
const imageField = document.querySelector("#image-field");
const audioField = document.querySelector("#audio-field");
const videoInput = document.querySelector("#video-input");
const imageInput = document.querySelector("#image-input");
const audioInput = document.querySelector("#audio-input");

let pollTimer = null;

const setProgress = (progress, message) => {
  const value = Math.max(0, Math.min(100, Number(progress) || 0));
  progressFill.style.width = `${value}%`;
  progressValue.textContent = `${value}%`;
  statusText.textContent = message;
};

overlayOpacity.addEventListener("input", () => {
  overlayOpacityValue.textContent = `${overlayOpacity.value}%`;
});

lyricGap.addEventListener("input", () => {
  lyricGapValue.textContent = `${lyricGap.value}s`;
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
  data.set("lyricGapHideSeconds", lyricGap.value);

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

sourceModeInputs.forEach((input) => {
  input.addEventListener("change", syncSourceMode);
});
syncSourceMode();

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
