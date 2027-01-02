import { Camera } from './lib/camera.js';
const api = window.cropfold, camera = new Camera(document.querySelector('canvas'), (why) => api.camFail(why));
api.onCam((id) => camera.start(id));
