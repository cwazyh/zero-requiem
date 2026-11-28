const player = document.getElementById('music-player');

if (player) {
  const [vertexSource, fragmentSource] = await Promise.all([
    fetch('assets/zr-glass.vert').then((response) => response.text()),
    fetch('assets/zr-glass.frag').then((response) => response.text())
  ]);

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
        'u_blurredBg', 'u_bg', 'u_resolution', 'u_dpr', 'u_mouse', 'u_mouseSpring',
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
        thickness: 20,
        distance: 0.05,
        factor: 1.4,
        dispersion: 7,
        fresnelRange: 20,
        fresnelFactor: 0.3,
        fresnelHardness: 0.2,
        glareRange: 30,
        glareFactor: 0.9,
        glareHardness: 0.2,
        glareConvergence: 0.5,
        glareOpposite: 0.8,
        angle: 0
      };

      const upload = () => {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, bgTexture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scene);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, blurTexture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, blurCanvas);
      };

      const paintScene = () => {
        const w = scene.width;
        const h = scene.height;
        const playerRect = player.getBoundingClientRect();
        const cssWidth = w / dpr;
        const cssHeight = h / dpr;
        sceneCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        sceneCtx.clearRect(0, 0, cssWidth, cssHeight);
        sceneCtx.fillStyle = '#141616';
        sceneCtx.fillRect(0, 0, cssWidth, cssHeight);
        for (const image of document.querySelectorAll('img')) {
          if (player.contains(image) || !image.complete || !image.naturalWidth) continue;
          const r = image.getBoundingClientRect();
          if (r.bottom < playerRect.top || r.top > playerRect.bottom ||
              r.right < playerRect.left || r.left > playerRect.right) continue;
          sceneCtx.drawImage(image, r.left - playerRect.left, r.top - playerRect.top, r.width, r.height);
        }
        sceneCtx.setTransform(1, 0, 0, 1, 0, 0);

        blurCtx.setTransform(1, 0, 0, 1, 0, 0);
        blurCtx.clearRect(0, 0, w, h);
        blurCtx.filter = `blur(${Math.max(4, h * 0.06)}px)`;
        blurCtx.drawImage(scene, 0, 0);
        upload();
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
        scene.width = canvas.width;
        scene.height = canvas.height;
        blurCanvas.width = canvas.width;
        blurCanvas.height = canvas.height;
        centerX = canvas.width / 2;
        centerY = canvas.height / 2;
        targetX = centerX;
        targetY = centerY;
        springX = centerX;
        springY = centerY;
        gl.viewport(0, 0, canvas.width, canvas.height);

        gl.uniform2f(u.u_resolution, canvas.width, canvas.height);
        gl.uniform1f(u.u_dpr, dpr);
        gl.uniform2f(u.u_mouse, 0, 0);
        gl.uniform1f(u.u_mergeRate, 0);
        gl.uniform1f(u.u_shapeWidth, rect.width);
        gl.uniform1f(u.u_shapeHeight, rect.height);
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

      const frame = () => {
        springX += (targetX - springX) * 0.11;
        springY += (targetY - springY) * 0.11;
        gl.uniform2f(u.u_mouseSpring, springX, springY);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        requestAnimationFrame(frame);
      };

      player.prepend(canvas);
      player.classList.add('zr-glass-active');
      new ResizeObserver(resize).observe(player);
      window.addEventListener('scroll', paintScene, { passive: true });
      setInterval(paintScene, 300);
      setInterval(syncCover, 1000);
      resize();
      frame();
    } catch (error) {
      canvas.remove();
      player.classList.remove('zr-glass-active');
      console.warn('Liquid glass WebGL disabled:', error);
    }
  }
}
