export function setupVoice({ record, read, status, message, transcribe }) {
  const speech = window.speechSynthesis;
  const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4']
    .find(type => window.MediaRecorder?.isTypeSupported(type));
  let active;

  function announce(text) {
    status.textContent = text;
    status.hidden = !text;
  }

  function listen(stream, capture) {
    const chunks = [];
    const recorder = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 48_000 });
    capture.recorder = recorder;
    return new Promise((resolve, reject) => {
      const stop = () => { if (recorder.state === 'recording') recorder.stop(); };
      const timer = setTimeout(stop, 12_000);
      capture.controller.signal.addEventListener('abort', stop, { once: true });
      recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
      recorder.addEventListener('stop', () => {
        clearTimeout(timer);
        resolve(new Blob(chunks, { type: recorder.mimeType.split(';')[0] }));
      }, { once: true });
      recorder.addEventListener('error', event => {
        clearTimeout(timer);
        reject(event.error);
      }, { once: true });
      try { recorder.start(); }
      catch (error) { clearTimeout(timer); reject(error); }
    });
  }

  record.addEventListener('click', async () => {
    if (active) {
      if (active.recorder?.state === 'recording') active.recorder.stop();
      return;
    }
    const capture = { controller: new AbortController() };
    const { signal } = capture.controller;
    active = capture;
    record.disabled = true;
    speech?.cancel();
    announce('Your recording will be sent to Gemini for transcription.');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
      if (signal.aborted) return;
      record.disabled = false;
      record.textContent = 'Stop recording';
      record.setAttribute('aria-pressed', 'true');
      announce('Recording · up to 12 seconds');
      const audio = await listen(stream, capture);
      stream.getTracks().forEach(track => track.stop());
      if (signal.aborted) return;
      if (!audio.size) { announce('No audio recorded. Try again or type your message.'); return; }
      record.disabled = true;
      record.setAttribute('aria-pressed', 'false');
      announce('Transcribing…');
      const transcript = await transcribe(audio, signal);
      if (signal.aborted) return;
      const draft = [message.value.trim(), transcript].filter(Boolean).join(' ');
      if (draft.length > message.maxLength) { announce('Shorten the draft before adding this recording.'); return; }
      message.value = draft;
      announce('Review the transcript before sending.');
    } catch (error) {
      if (!signal.aborted) announce(error.name === 'NotAllowedError' ? 'Microphone permission was denied. You can type instead.'
        : error.name === 'NotFoundError' ? 'No microphone was found. You can type instead.' : error.message);
    } finally {
      stream?.getTracks().forEach(track => track.stop());
      active = undefined;
      record.disabled = false;
      record.textContent = 'Dictate with Gemini';
      record.setAttribute('aria-pressed', 'false');
    }
  });

  read.hidden = !speech || !window.SpeechSynthesisUtterance;
  read.addEventListener('click', () => {
    const enabled = read.getAttribute('aria-pressed') === 'true';
    read.setAttribute('aria-pressed', String(!enabled));
    if (enabled) speech.cancel();
  });

  function clear() {
    active?.controller.abort();
    speech?.cancel();
    announce('');
  }
  window.addEventListener('pagehide', clear);
  return {
    clear,
    enableRecording(available) { record.hidden = !available || !mime || !navigator.mediaDevices?.getUserMedia; },
    speak(text) {
      if (read.hidden || read.getAttribute('aria-pressed') !== 'true' || active) return;
      speech.cancel();
      const reply = new SpeechSynthesisUtterance(text);
      reply.lang = 'en-IN';
      speech.speak(reply);
    },
  };
}
