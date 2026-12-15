import type { CV } from '@techstark/opencv-js';

interface OpenCVBootstrap extends CV {
  then?: (ready: (runtime: CV) => void) => void;
}

interface OpenCVWindow extends Window {
  cv?: OpenCVBootstrap;
}

let openCvRuntimePromise: Promise<{ cv: CV }> | null = null;

function waitForOpenCv(bootstrap: OpenCVBootstrap): Promise<{ cv: CV }> {
  return new Promise((resolve, reject) => {
    const ready = (runtime: CV): void => {
      if (typeof runtime.Mat !== 'function' || typeof runtime.CLAHE !== 'function') {
        reject(new Error('The OpenCV.js runtime is missing required image-processing APIs.'));
        return;
      }
      resolve({ cv: runtime });
    };

    if (typeof bootstrap.then === 'function') bootstrap.then(ready);
    else if (typeof bootstrap.Mat === 'function') ready(bootstrap);
    else reject(new Error('Could not initialize the OpenCV.js runtime.'));
  });
}

export function loadOpenCv(): Promise<{ cv: CV }> {
  if (openCvRuntimePromise) return openCvRuntimePromise;

  const existingRuntime = (window as OpenCVWindow).cv;
  if (existingRuntime) {
    openCvRuntimePromise = waitForOpenCv(existingRuntime);
    return openCvRuntimePromise;
  }

  openCvRuntimePromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.async = true;
    script.src = new URL('assets/opencv/opencv.js', document.baseURI).toString();
    script.onload = () => {
      const runtime = (window as OpenCVWindow).cv;
      if (!runtime) {
        reject(new Error('OpenCV.js loaded without exposing its runtime.'));
        return;
      }
      waitForOpenCv(runtime).then(resolve, reject);
    };
    script.onerror = () => reject(new Error('Could not load the local OpenCV.js asset.'));
    document.head.appendChild(script);
  });

  return openCvRuntimePromise.catch((error: unknown) => {
    openCvRuntimePromise = null;
    throw error;
  });
}
