const player = document.getElementById('music-player');

if (player) {
  const [vertexSource, fragmentSource] = await Promise.all([
    fetch('assets/zr-glass.vert').then((response) => response.text()),
    fetch('assets/zr-glass.frag').then((response) => response.text())
  ]);

  player.setAttribute('data-zr-glass-player', '');

  const canvas = document.createElement('canvas');
  canvas.className = 'zr-glass-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, premultipliedAlpha: false });

  if (gl) {
    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(shader) || 'shader compile failed');
      }
      return shader;
    };

    try {
      const program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentSource));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(program) || 'program link failed');
      }
      gl.useProgram(program);

      const quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const position = gl.getAttribLocation(program, 'a_position');
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

      const names = [
        'u_blurredBg', 'u_bg', 'u_bgScale', 'u_bgOffset', 'u_resolution', 'u_dpr', 'u_mouse', 'u_mouseSpring',
        'u_mergeRate', 'u_shapeWidth', 'u_shapeHeight', 'u_shapeRadius',
        'u_cornerHorizontal', 'u_cornerVertical', 'u_tint', 'u_refThickness',
        'u_refDistance', 'u_refFactor', 'u_refDispersion', 'u_refFresnelRange',
        'u_refFresnelFactor', 'u_refFresnelHardness', 'u_darkEdgeWidth',
        'u_darkEdgeFactor', 'u_darkEdgeSoftness', 'u_darkEdgeFade', 'u_darkEdgeRange',
        'u_darkEdgeLighting', 'u_contourCount', 'u_glareRange', 'u_glareConvergence',
        'u_glareOppositeFactor', 'u_glareFactor', 'u_glareHardness', 'u_glareAngle',
        'u_blurEdge', 'u_showShape1', 'STEP'
      ];
      const u = Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, name)]));

      const makeTexture = (unit) => {
        const texture = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return texture;
      };
      const bgTexture = makeTexture(0);
      const blurTexture = makeTexture(1);
      gl.uniform1i(u.u_bg, 0);
      gl.uniform1i(u.u_blurredBg, 1);

      const scene = document.createElement('canvas');
      const sceneCtx = scene.getContext('2d');
      const blurCanvas = document.createElement('canvas');
      const blurCtx = blurCanvas.getContext('2d');
      let cover = null;
      let coverSource = '';

      const settings = {
        thickness: 30,
        distance: 0.12,
        factor: 1.5,
        dispersion: 1.5,
        fresnelRange: 20,
        fresnelFactor: 30,
        fresnelHardness: 0.2,
        glareRange: 30,
        glareFactor: 90,
        glareHardness: 0.2,
        glareConvergence: 0.5,
        glareOpposite: 0.8,
        angle: 0
      };

      let dirty = true;
      let activeVideos = [];
      let videoQueued = false;
      const gifPlayers = new Map();

      const prepareGif = async (element) => {
        if (gifPlayers.has(element) || typeof ImageDecoder !== 'function') return;
        gifPlayers.set(element, null);
        try {
          const data = await fetch(element.currentSrc || element.src).then((response) => response.arrayBuffer());
          const decoder = new ImageDecoder({ data, type: 'image/gif' });
          await decoder.tracks.ready;
          const count = decoder.tracks.selectedTrack.frameCount || 1;
          const frames = [];
          let duration = 0;
          for (let index = 0; index < count; index += 1) {
            const { image } = await decoder.decode({ frameIndex: index });
            const frameDuration = (image.duration || 100000) / 1000;
            const bitmap = await createImageBitmap(image);
            image.close();
            frames.push({ bitmap, duration: frameDuration });
            duration += frameDuration;
          }
          decoder.close();
          if (!frames.length) return;
          gifPlayers.set(element, { frames, duration, start: 0 });
        } catch (error) {
          console.warn('Animated backdrop decode failed:', error);
          gifPlayers.delete(element);
        }
      };

      const upload = () => {
        dirty = true;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, bgTexture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scene);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, blurTexture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, blurCanvas);
      };

      const PAD = 56;
      let captureRect = { left: 0, top: 0, right: 0, bottom: 0 };

      const paintScene = () => {
        const w = scene.width;
        const h = scene.height;
        const rect = player.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        captureRect = {
          left: rect.left - PAD,
          top: rect.top - PAD,
          right: rect.right + PAD,
          bottom: rect.bottom + PAD
        };

        activeVideos = [];
        sceneCtx.setTransform(1, 0, 0, 1, 0, 0);
        sceneCtx.globalAlpha = 1;
        sceneCtx.fillStyle = getComputedStyle(document.body).backgroundColor || '#141616';
        sceneCtx.fillRect(0, 0, w, h);

        for (const element of document.querySelectorAll('body *')) {
          if (element.closest?.('[data-zr-glass-player]')) continue;
          const r = element.getBoundingClientRect();
          if (r.width < 1 || r.height < 1) continue;
          if (r.bottom <= captureRect.top || r.top >= captureRect.bottom ||
              r.right <= captureRect.left || r.left >= captureRect.right) continue;

          const x = r.left - captureRect.left;
          const y = r.top - captureRect.top;
          const style = getComputedStyle(element);
          if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;

          const background = style.backgroundColor;
          if (background && background !== 'rgba(0, 0, 0, 0)' && background !== 'transparent') {
            sceneCtx.fillStyle = background;
            sceneCtx.fillRect(x, y, r.width, r.height);
          }

          if (element instanceof HTMLImageElement && element.complete && element.naturalWidth) {
            sceneCtx.drawImage(element, x, y, r.width, r.height);
            if (/\.gif(\?|$)/i.test(element.currentSrc || element.src)) {
              activeVideos.push({ element, x, y, width: r.width, height: r.height });
            }
          } else if (element instanceof HTMLVideoElement && element.readyState >= 2) {
            activeVideos.push({ element, x, y, width: r.width, height: r.height });
          } else if (element.childNodes.length === 1 && element.firstChild.nodeType === Node.TEXT_NODE) {
            const text = element.firstChild.textContent.trim();
            if (text) {
              sceneCtx.save();
              sceneCtx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
              sceneCtx.fillStyle = style.color;
              sceneCtx.textBaseline = 'top';
              sceneCtx.beginPath();
              sceneCtx.rect(x, y, r.width, r.height);
              sceneCtx.clip();
              sceneCtx.fillText(text, x, y + (parseFloat(style.fontSize) || 16) * 0.15);
              sceneCtx.restore();
            }
          }
        }

        refreshBlur();
      };

      const refreshBlur = () => {
        blurCtx.setTransform(1, 0, 0, 1, 0, 0);
        blurCtx.clearRect(0, 0, scene.width, scene.height);
        blurCtx.filter = `blur(${Math.max(1, scene.height * 0.008)}px)`;
        blurCtx.drawImage(scene, 0, 0);
        upload();
      };

      const findMedia = () => {
        const rect = player.getBoundingClientRect();
        const cap = {
          left: rect.left - PAD,
          top: rect.top - PAD,
          right: rect.right + PAD,
          bottom: rect.bottom + PAD
        };
        for (const element of document.querySelectorAll('img, video')) {
          if (player.contains(element)) continue;
          const isGif = element instanceof HTMLImageElement && /\.gif(\?|$)/i.test(element.currentSrc || element.src);
          const isVideo = element instanceof HTMLVideoElement;
          if (!isGif && !isVideo) continue;
          if (isGif) prepareGif(element);
          const decoded = gifPlayers.has(element);
          const r = element.getBoundingClientRect();
          if (r.bottom <= cap.top || r.top >= cap.bottom || r.right <= cap.left || r.left >= cap.right) continue;
          const style = getComputedStyle(element);
          if (!decoded && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) continue;
          activeVideos.push({
            element,
            x: r.left - cap.left,
            y: r.top - cap.top,
            width: r.width,
            height: r.height
          });
        }
      };

      const paintVideos = () => {
        if (!activeVideos.length) findMedia();
        if (!activeVideos.length) return;
        const playerRect = player.getBoundingClientRect();
        for (const media of activeVideos) {
          const element = media.element;
          const r = element.getBoundingClientRect();
          media.x = r.left - playerRect.left + PAD;
          media.y = r.top - playerRect.top + PAD;
          media.width = r.width;
          media.height = r.height;
          const gif = gifPlayers.get(element);
          if (gif) {
            let elapsed = (performance.now() - gif.start) % gif.duration;
            let index = 0;
            while (index < gif.frames.length - 1 && elapsed >= gif.frames[index].duration) {
              elapsed -= gif.frames[index].duration;
              index += 1;
            }
            const bitmap = gif.frames[index].bitmap;
            sceneCtx.drawImage(bitmap, media.x, media.y, media.width, media.height);
          } else if (element instanceof HTMLVideoElement ? element.readyState >= 2 : element.complete && element.naturalWidth) {
            sceneCtx.drawImage(element, media.x, media.y, media.width, media.height);
          }
        }
        refreshBlur();
      };

      const syncCover = () => {
        const raw = getComputedStyle(player).getPropertyValue('--queue-cover').trim();
        if (raw === coverSource) return;
        coverSource = raw;
        const match = raw.match(/url\("?(.+?)"?\)/);
        if (!match || match[1] === 'none') {
          cover = null;
          paintScene();
          return;
        }
        const image = new Image();
        image.onload = () => {
          cover = image;
          paintScene();
        };
        image.src = match[1].replace(/^["']|["']$/g, '');
      };

      let dpr = 1;
      let centerX = 0;
      let centerY = 0;
      let targetX = 0;
      let targetY = 0;
      let springX = 0;
      let springY = 0;

      const resize = () => {
        const rect = player.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(rect.width * dpr);
        canvas.height = Math.round(rect.height * dpr);
        scene.width = Math.round(rect.width) + PAD * 2;
        scene.height = Math.round(rect.height) + PAD * 2;
        blurCanvas.width = scene.width;
        blurCanvas.height = scene.height;
        centerX = canvas.width / 2;
        centerY = canvas.height / 2;
        targetX = centerX;
        targetY = centerY;
        springX = centerX;
        springY = centerY;
        gl.viewport(0, 0, canvas.width, canvas.height);
        dirty = true;

        gl.uniform2f(u.u_resolution, canvas.width, canvas.height);
        gl.uniform1f(u.u_dpr, dpr);
        gl.uniform2f(u.u_mouse, 0, 0);
        gl.uniform1f(u.u_mergeRate, 0);
        gl.uniform1f(u.u_shapeWidth, rect.width);
        gl.uniform1f(u.u_shapeHeight, rect.height);
        gl.uniform2f(u.u_bgScale, rect.width / scene.width, rect.height / scene.height);
        gl.uniform2f(u.u_bgOffset, PAD / scene.width, PAD / scene.height);
        gl.uniform1f(u.u_shapeRadius, Math.min(32, rect.height / 2));
        gl.uniform4f(u.u_cornerHorizontal, 0, 0, 0, 0);
        gl.uniform4f(u.u_cornerVertical, 0, 0, 0, 0);
        gl.uniform4f(u.u_tint, 1, 1, 1, 0);
        gl.uniform1f(u.u_refThickness, settings.thickness);
        gl.uniform1f(u.u_refDistance, settings.distance);
        gl.uniform1f(u.u_refFactor, settings.factor);
        gl.uniform1f(u.u_refDispersion, settings.dispersion);
        gl.uniform1f(u.u_refFresnelRange, settings.fresnelRange);
        gl.uniform1f(u.u_refFresnelFactor, settings.fresnelFactor);
        gl.uniform1f(u.u_refFresnelHardness, settings.fresnelHardness);
        gl.uniform1f(u.u_darkEdgeWidth, 1);
        gl.uniform1f(u.u_darkEdgeFactor, 0);
        gl.uniform1f(u.u_darkEdgeSoftness, 0);
        gl.uniform1f(u.u_darkEdgeFade, 0);
        gl.uniform1f(u.u_darkEdgeRange, 0);
        gl.uniform1f(u.u_darkEdgeLighting, 0);
        gl.uniform1i(u.u_contourCount, 0);
        gl.uniform1f(u.u_glareRange, settings.glareRange);
        gl.uniform1f(u.u_glareConvergence, settings.glareConvergence);
        gl.uniform1f(u.u_glareOppositeFactor, settings.glareOpposite);
        gl.uniform1f(u.u_glareFactor, settings.glareFactor);
        gl.uniform1f(u.u_glareHardness, settings.glareHardness);
        gl.uniform1f(u.u_glareAngle, settings.angle);
        gl.uniform1i(u.u_blurEdge, 0);
        gl.uniform1i(u.u_showShape1, 0);
        gl.uniform1i(u.STEP, 9);
        syncCover();
        paintScene();
      };

      player.addEventListener('pointermove', (event) => {
        const rect = player.getBoundingClientRect();
        targetX = centerX + ((event.clientX - rect.left) * dpr - centerX) * 0.05;
        targetY = centerY + ((event.clientY - rect.top) * dpr - centerY) * 0.05;
      });
      player.addEventListener('pointerleave', () => {
        targetX = centerX;
        targetY = centerY;
      });

      let paintQueued = false;
      const schedulePaint = () => {
        if (paintQueued) return;
        paintQueued = true;
        requestAnimationFrame(() => {
          paintQueued = false;
          paintScene();
        });
      };

      const watchVideos = () => {
        for (const image of document.querySelectorAll('img')) {
          if (image.__zrWatched || player.contains(image)) continue;
          image.__zrWatched = true;
          image.addEventListener('load', schedulePaint);
          if (image.complete) schedulePaint();
        }
        for (const video of document.querySelectorAll('video')) {
          if (video.__zrWatched || player.contains(video)) continue;
          video.__zrWatched = true;
          const onFrame = () => {
            if (videoQueued) return;
            videoQueued = true;
            requestAnimationFrame(() => {
              videoQueued = false;
              paintVideos();
            });
            if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(onFrame);
          };
          if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(onFrame);
        }
      };

      const mutations = new MutationObserver((records) => {
        for (const record of records) {
          const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
          if (target && player.contains(target)) continue;
          schedulePaint();
          break;
        }
      });
      mutations.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      window.addEventListener('scroll', schedulePaint, { passive: true });
      document.addEventListener('transitionend', schedulePaint, true);
      document.addEventListener('animationend', schedulePaint, true);
      setInterval(watchVideos, 1000);
      watchVideos();

      const frame = () => {
        paintVideos();
        const moving = Math.abs(targetX - springX) > 0.05 || Math.abs(targetY - springY) > 0.05;
        if (moving) springX += (targetX - springX) * 0.11;
        if (moving) springY += (targetY - springY) * 0.11;
        if (dirty || moving) {
          gl.uniform2f(u.u_mouseSpring, springX, springY);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          dirty = false;
        }
        requestAnimationFrame(frame);
      };

      player.prepend(canvas);
      player.classList.add('zr-glass-active');
      new ResizeObserver(resize).observe(player);
      setInterval(() => { syncCover(); schedulePaint(); }, 1000);
      resize();
      frame();
    } catch (error) {
      canvas.remove();
      player.classList.remove('zr-glass-active');
      console.warn('Liquid glass WebGL disabled:', error);
    }
  }
}
