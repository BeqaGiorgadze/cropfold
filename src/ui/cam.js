const api = window.cropfold, video = document.querySelector('video');
let stream = null;
api.onCam(async (id) => {
  for (const t of stream?.getTracks() || []) t.stop();
  try { stream = video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { ...(id ? { deviceId: { ideal: id } } : {}), width: { ideal: 640 }, height: { ideal: 480 } } }); }
  catch (err) { api.camFail(`${err.name}: ${err.message}`); }
});
