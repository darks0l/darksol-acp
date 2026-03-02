// === ASCII ART SOLARIZED SHADER BACKGROUND (same as darksol.net) ===
(function () {
  const canvas = document.getElementById('moon-canvas');
  const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
  if (!gl) return;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
    canvas.style.width = window.innerWidth + 'px';
    canvas.style.height = window.innerHeight + 'px';
    gl.viewport(0, 0, canvas.width, canvas.height);
  }
  resize();
  window.addEventListener('resize', resize);

  const vsSource = `
    attribute vec2 a_position;
    void main() { gl_Position = vec4(a_position, 0.0, 1.0); }
  `;

  const fsSource = `
    precision highp float;
    uniform float u_time;
    uniform vec2 u_resolution;
    uniform vec2 u_mouse;
    uniform float u_scroll;

    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

    float noise(vec2 p) {
      vec2 i = floor(p); vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      float a = hash(i), b = hash(i + vec2(1.0, 0.0));
      float c = hash(i + vec2(0.0, 1.0)), d = hash(i + vec2(1.0, 1.0));
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }

    float fbm(vec2 p) {
      float v = 0.0, a = 0.5;
      mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
      for (int i = 0; i < 5; i++) { v += a * noise(p); p = rot * p * 2.0; a *= 0.5; }
      return v;
    }

    float asciiDensity(float v) { float steps = 10.0; return floor(v * steps) / steps; }

    void main() {
      vec2 uv = gl_FragCoord.xy / u_resolution;
      float cellSize = u_resolution.x < 600.0 ? 8.0 : 12.0;
      vec2 cell = floor(gl_FragCoord.xy / cellSize);
      vec2 cellUV = cell * cellSize / u_resolution;
      float t = u_time * 0.15;
      vec2 q = vec2(fbm(cellUV * 4.0 + t * 0.3), fbm(cellUV * 4.0 + vec2(5.2, 1.3) + t * 0.2));
      float f = fbm(cellUV * 4.0 + q * 1.5 + t * 0.1);
      vec2 center = vec2(0.5 + u_mouse.x * 0.05, 0.5 + u_mouse.y * 0.05);
      float dist = length(cellUV - center);
      f += smoothstep(0.8, 0.0, dist) * 0.5;
      float ascii = asciiDensity(f);
      vec2 inCell = fract(gl_FragCoord.xy / cellSize);
      float charShape = smoothstep(0.0, 0.1, inCell.y) * smoothstep(1.0, 0.85, inCell.y);
      charShape *= smoothstep(0.0, 0.08, inCell.x) * smoothstep(1.0, 0.9, inCell.x);
      float fill = step(1.0 - ascii, max(inCell.x, inCell.y) * 0.5 + 0.3);
      charShape *= mix(0.3, 1.0, fill * ascii);

      vec3 blue0 = vec3(0.02, 0.04, 0.10);
      vec3 blue1 = vec3(0.04, 0.08, 0.18);
      vec3 blue2 = vec3(0.06, 0.12, 0.28);
      vec3 blue3 = vec3(0.08, 0.18, 0.40);
      vec3 blue4 = vec3(0.12, 0.28, 0.55);
      vec3 blue5 = vec3(0.15, 0.38, 0.68);
      vec3 blue6 = vec3(0.20, 0.50, 0.80);
      vec3 blue7 = vec3(0.30, 0.60, 0.90);
      vec3 blue8 = vec3(0.45, 0.72, 0.95);
      vec3 blue9 = vec3(0.65, 0.85, 1.0);

      vec3 col;
      if (ascii < 0.1) col = blue0;
      else if (ascii < 0.2) col = blue1;
      else if (ascii < 0.3) col = blue2;
      else if (ascii < 0.4) col = blue3;
      else if (ascii < 0.5) col = blue4;
      else if (ascii < 0.6) col = blue5;
      else if (ascii < 0.7) col = blue6;
      else if (ascii < 0.8) col = blue7;
      else if (ascii < 0.9) col = blue8;
      else col = blue9;

      col *= charShape;
      col *= 1.0 - dot(uv - 0.5, uv - 0.5) * 1.5;
      col *= max(0.2, 1.0 - u_scroll);
      col *= sin(gl_FragCoord.y * 1.5) * 0.03 + 1.0;
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  function createShader(type, source) {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.error(gl.getShaderInfoLog(s)); gl.deleteShader(s); return null; }
    return s;
  }

  const vs = createShader(gl.VERTEX_SHADER, vsSource);
  const fs = createShader(gl.FRAGMENT_SHADER, fsSource);
  const program = gl.createProgram();
  gl.attachShader(program, vs); gl.attachShader(program, fs); gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { console.error(gl.getProgramInfoLog(program)); return; }
  gl.useProgram(program);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(program, 'a_position');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const uTime = gl.getUniformLocation(program, 'u_time');
  const uRes = gl.getUniformLocation(program, 'u_resolution');
  const uMouse = gl.getUniformLocation(program, 'u_mouse');
  const uScroll = gl.getUniformLocation(program, 'u_scroll');

  let mouseX = 0, mouseY = 0, scrollY = 0;
  window.addEventListener('mousemove', (e) => { mouseX = (e.clientX / window.innerWidth - 0.5) * 2; mouseY = (e.clientY / window.innerHeight - 0.5) * -2; });
  window.addEventListener('scroll', () => { scrollY = window.scrollY; });

  const startTime = Date.now();
  function render() {
    requestAnimationFrame(render);
    const t = (Date.now() - startTime) / 1000;
    gl.uniform1f(uTime, t);
    gl.uniform2f(uRes, canvas.width, canvas.height);
    gl.uniform2f(uMouse, mouseX, mouseY);
    gl.uniform1f(uScroll, Math.min(1, scrollY / window.innerHeight));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  render();
})();

// Mobile nav
document.querySelector('.nav-toggle').addEventListener('click', () => { document.querySelector('.nav-links').classList.toggle('open'); });
document.querySelectorAll('.nav-links a').forEach(link => { link.addEventListener('click', () => { document.querySelector('.nav-links').classList.remove('open'); }); });

// Scroll fade-in
const observer = new IntersectionObserver((entries) => { entries.forEach((e) => { if (e.isIntersecting) e.target.classList.add('visible'); }); }, { threshold: 0.1 });
document.querySelectorAll('.fade-in').forEach((el) => observer.observe(el));

// Nav scroll effect
window.addEventListener('scroll', () => { document.getElementById('navbar').style.background = window.scrollY > 50 ? 'rgba(10, 10, 15, 0.95)' : 'rgba(10, 10, 15, 0.9)'; });
