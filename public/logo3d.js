// CarbonShift 3D logo — raw WebGL, zero dependencies, no CDN.
// A gold metallic ring + dark dial + two clock hands, slowly rotating.
// Every <canvas data-logo3d> inside a .logo-3d wrapper becomes a live logo.
// If WebGL is unavailable (or fails), the wrapper keeps its flat SVG fallback
// and the page is unaffected. Rendering pauses when the tab is hidden or no
// logo is on screen, and devicePixelRatio is capped at 2 — the logo stays
// cheap: one small program, ~1k triangles per logo, one shared animation loop.

(function () {
  "use strict";

  var VERT = [
    "attribute vec3 aPos;",
    "attribute vec3 aNormal;",
    "uniform mat4 uMVP;",
    "uniform mat4 uModel;",
    "varying vec3 vNormal;",
    "varying vec3 vWorld;",
    "void main() {",
    "  vec4 w = uModel * vec4(aPos, 1.0);",
    "  vWorld = w.xyz;",
    "  vNormal = normalize((uModel * vec4(aNormal, 0.0)).xyz);",
    "  gl_Position = uMVP * vec4(aPos, 1.0);",
    "}",
  ].join("\n");

  var FRAG = [
    "precision mediump float;",
    "uniform vec3 uColor;",
    "uniform vec3 uLight;",
    "uniform float uShine;",
    "varying vec3 vNormal;",
    "varying vec3 vWorld;",
    "void main() {",
    "  vec3 n = normalize(vNormal);",
    "  vec3 l = normalize(uLight);",
    "  float diff = max(dot(n, l), 0.0);",
    "  vec3 view = normalize(vec3(0.0, 0.0, 5.0) - vWorld);",
    "  vec3 halfv = normalize(l + view);",
    "  float spec = pow(max(dot(n, halfv), 0.0), 24.0) * uShine;",
    "  vec3 col = uColor * (0.35 + 0.65 * diff) + vec3(1.0, 0.9, 0.6) * spec;",
    "  gl_FragColor = vec4(col, 1.0);",
    "}",
  ].join("\n");

  // --- minimal mat4 helpers (column-major, like WebGL) ---
  function mat4Identity() {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }
  function mat4Multiply(a, b) {
    var o = new Array(16);
    for (var c = 0; c < 4; c++) {
      for (var r = 0; r < 4; r++) {
        o[c * 4 + r] =
          a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }
  function mat4Perspective(fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2);
    var nf = 1 / (near - far);
    return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
  }
  function mat4Translate(x, y, z) {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
  }
  function mat4RotateX(a) {
    var c = Math.cos(a), s = Math.sin(a);
    return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
  }
  function mat4RotateY(a) {
    var c = Math.cos(a), s = Math.sin(a);
    return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
  }
  function mat4RotateZ(a) {
    var c = Math.cos(a), s = Math.sin(a);
    return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }
  function mat4Scale(x, y, z) {
    return [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
  }

  // --- geometry builders (positions + normals, indexed) ---
  function buildTorus(R, r, tubular, radial) {
    var pos = [], nor = [], idx = [];
    for (var j = 0; j <= radial; j++) {
      var v = (j / radial) * Math.PI * 2;
      var cv = Math.cos(v), sv = Math.sin(v);
      for (var i = 0; i <= tubular; i++) {
        var u = (i / tubular) * Math.PI * 2;
        var cu = Math.cos(u), su = Math.sin(u);
        var cx = R * cu, cy = R * su;
        pos.push(cx + r * cu * cv, cy + r * su * cv, r * sv);
        nor.push(cu * cv, su * cv, sv);
      }
    }
    for (var jj = 0; jj < radial; jj++) {
      for (var ii = 0; ii < tubular; ii++) {
        var a = jj * (tubular + 1) + ii, b = a + tubular + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    return { pos: pos, nor: nor, idx: idx };
  }
  function buildDisc(radius, segments) {
    var pos = [0, 0, 0], nor = [0, 0, 1], idx = [];
    for (var i = 0; i <= segments; i++) {
      var a = (i / segments) * Math.PI * 2;
      pos.push(Math.cos(a) * radius, Math.sin(a) * radius, 0);
      nor.push(0, 0, 1);
    }
    for (var k = 1; k <= segments; k++) idx.push(0, k, k + 1);
    return { pos: pos, nor: nor, idx: idx };
  }
  function buildBox(w, h, d) {
    var x = w / 2, y = h / 2, z = d / 2;
    var pos = [
      -x, -y, -z, x, -y, -z, x, y, -z, -x, y, -z,
      -x, -y, z, x, -y, z, x, y, z, -x, y, z,
    ];
    var nor = [
      0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
      0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
    ];
    // Only front/back faces carry normals; sides are thin and rarely seen.
    // Add side quads with approximate normals so edges catch light.
    var sidePos = [
      -x, -y, -z, x, -y, -z, x, -y, z, -x, -y, z,
      -x, y, -z, x, y, -z, x, y, z, -x, y, z,
      -x, -y, -z, -x, y, -z, -x, y, z, -x, -y, z,
      x, -y, -z, x, y, -z, x, y, z, x, -y, z,
    ];
    var sideNor = [
      0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
      0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
      -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
      1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
    ];
    var idx = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6];
    var base = 8;
    for (var q = 0; q < 4; q++) {
      idx.push(base + q * 4, base + q * 4 + 1, base + q * 4 + 2, base + q * 4, base + q * 4 + 2, base + q * 4 + 3);
    }
    return { pos: pos.concat(sidePos), nor: nor.concat(sideNor), idx: idx };
  }

  function compile(gl, type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { gl.deleteShader(sh); return null; }
    return sh;
  }

  function makeMesh(gl, prog, geom) {
    var pb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(geom.pos), gl.STATIC_DRAW);
    var nb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, nb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(geom.nor), gl.STATIC_DRAW);
    var ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(geom.idx), gl.STATIC_DRAW);
    return { pb: pb, nb: nb, ib: ib, count: geom.idx.length, aPos: gl.getAttribLocation(prog, "aPos"), aNormal: gl.getAttribLocation(prog, "aNormal") };
  }
  function drawMesh(gl, mesh) {
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.pb);
    gl.enableVertexAttribArray(mesh.aPos);
    gl.vertexAttribPointer(mesh.aPos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.nb);
    gl.enableVertexAttribArray(mesh.aNormal);
    gl.vertexAttribPointer(mesh.aNormal, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ib);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
  }

  var GOLD = [0.79, 0.64, 0.15];
  var GOLD_BRIGHT = [0.83, 0.69, 0.22];
  var INK = [0.08, 0.08, 0.08];
  var LIGHT = [0.6, 0.8, 1.0];

  function initOne(canvas) {
    var gl = canvas.getContext("webgl", { alpha: true, antialias: true }) ||
             canvas.getContext("experimental-webgl", { alpha: true, antialias: true });
    if (!gl) return null;
    var vs = compile(gl, gl.VERTEX_SHADER, VERT);
    var fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return null;
    var prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    gl.useProgram(prog);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);
    var uMVP = gl.getUniformLocation(prog, "uMVP");
    var uModel = gl.getUniformLocation(prog, "uModel");
    var uColor = gl.getUniformLocation(prog, "uColor");
    var uLight = gl.getUniformLocation(prog, "uLight");
    var uShine = gl.getUniformLocation(prog, "uShine");
    var ring = makeMesh(gl, prog, buildTorus(0.62, 0.085, 44, 12));
    var dial = makeMesh(gl, prog, buildDisc(0.56, 44));
    var hourHand = makeMesh(gl, prog, buildBox(0.045, 0.3, 0.03));
    var minHand = makeMesh(gl, prog, buildBox(0.035, 0.44, 0.03));
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var size = canvas.clientWidth || 38;
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
    return {
      gl: gl, ring: ring, dial: dial, hourHand: hourHand, minHand: minHand,
      uMVP: uMVP, uModel: uModel, uColor: uColor, uLight: uLight, uShine: uShine,
      aspect: 1,
    };
  }

  function render(logo, t) {
    var gl = logo.gl;
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    var proj = mat4Perspective(0.6, logo.aspect, 0.1, 20);
    var view = mat4Translate(0, 0, -3.1);
    var vp = mat4Multiply(proj, view);
    // Turntable: a continuous rotation that is unmistakable between any two
    // screenshots seconds apart (full turn ≈ 12.6 s), with the hands ticking
    // like a clock. The previous slow oscillation (±0.55 rad over 52 s) read
    // as static in screenshots minutes apart.
    var tilt = mat4RotateX(0.32);
    var spin = mat4RotateY(t * 0.0005);
    var rot = mat4Multiply(tilt, spin); // rotation only (for normals + vWorld)
    var base = mat4Multiply(vp, rot); // full clip transform
    var minAngle = -((t * 0.001) % (Math.PI * 2));
    var hourAngle = minAngle / 12 - 1.9;

    function part(mesh, model, color, shine) {
      // uMVP carries projection; uModel carries rotation only, so normals and
      // the view vector stay in world space. Translation is ignored for
      // normals (w = 0 in the shader multiply).
      var mvp = mat4Multiply(base, model);
      var world = mat4Multiply(rot, model);
      gl.uniformMatrix4fv(logo.uMVP, false, new Float32Array(mvp));
      gl.uniformMatrix4fv(logo.uModel, false, new Float32Array(world));
      gl.uniform3fv(logo.uColor, new Float32Array(color));
      gl.uniform3fv(logo.uLight, new Float32Array(LIGHT));
      gl.uniform1f(logo.uShine, shine);
      drawMesh(gl, mesh);
    }
    part(logo.ring, mat4Identity(), GOLD, 0.9);
    part(logo.dial, mat4Translate(0, 0, -0.02), INK, 0.15);
    // Hands sit just above the dial, pivoting around the centre.
    var hourModel = mat4Multiply(mat4RotateZ(hourAngle), mat4Translate(0, 0.13, 0.03));
    part(logo.hourHand, hourModel, GOLD_BRIGHT, 0.7);
    var minModel = mat4Multiply(mat4RotateZ(minAngle), mat4Translate(0, 0.19, 0.05));
    part(logo.minHand, minModel, GOLD_BRIGHT, 0.7);
  }

  function init() {
    var canvases = Array.prototype.slice.call(document.querySelectorAll("canvas[data-logo3d]"));
    if (!canvases.length) return;
    var logos = [];
    canvases.forEach(function (canvas) {
      var logo = null;
      try { logo = initOne(canvas); } catch (e) { logo = null; }
      if (logo) {
        var wrap = canvas.closest(".logo-3d");
        if (wrap) wrap.classList.add("live");
        logos.push({ logo: logo, el: canvas, visible: true });
      }
    });
    if (!logos.length) return;
    if ("IntersectionObserver" in window) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          logos.forEach(function (item) {
            if (item.el === en.target) item.visible = en.isIntersecting;
          });
        });
      });
      logos.forEach(function (item) { io.observe(item.el); });
    }
    var start = performance.now();
    function frame(now) {
      if (!document.hidden) {
        logos.forEach(function (item) {
          if (item.visible) render(item.logo, now - start);
        });
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
