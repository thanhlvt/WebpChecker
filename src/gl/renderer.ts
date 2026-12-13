import vertSource from "./shaders/quad.vert.glsl?raw";
import fragSource from "./shaders/inspect.frag.glsl?raw";
import { FrameTexture } from "./texture";
import type { ViewMode } from "../store/useEditorStore";

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error("Failed to create WebGL2 shader");
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? "Unknown shader error";
    gl.deleteShader(shader);
    throw new Error(`Shader compile error: ${log}`);
  }
  return shader;
}

function createProgram(
  gl: WebGL2RenderingContext,
  vert: string,
  frag: string
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vert);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, frag);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error("Failed to create WebGL2 program");
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? "Unknown link error";
    gl.deleteProgram(program);
    throw new Error(`Program link error: ${log}`);
  }
  return program;
}

export class WebGL2Renderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private vbo: WebGLBuffer;
  private texture: FrameTexture;

  private uViewportSize: WebGLUniformLocation | null;
  private uImageSize: WebGLUniformLocation | null;
  private uPan: WebGLUniformLocation | null;
  private uZoom: WebGLUniformLocation | null;
  private uTexture: WebGLUniformLocation | null;
  private uViewMode: WebGLUniformLocation | null;
  private uCheckerSize: WebGLUniformLocation | null;

  private cssWidth = 1;
  private cssHeight = 1;
  private dpr = 1;
  private hasTexture = false;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error("WebGL2 is not supported in this browser/webview");
    }
    this.gl = gl;
    this.program = createProgram(gl, vertSource, fragSource);
    this.texture = new FrameTexture(gl);

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) {
      throw new Error("Failed to allocate WebGL2 buffers");
    }
    this.vao = vao;
    this.vbo = vbo;

    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    // Unit quad [0..1] x [0..1] as two triangles
    const quadVerts = new Float32Array([
      0, 0,
      1, 0,
      0, 1,
      0, 1,
      1, 0,
      1, 1,
    ]);
    gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.uViewportSize = gl.getUniformLocation(this.program, "u_viewport_size");
    this.uImageSize = gl.getUniformLocation(this.program, "u_image_size");
    this.uPan = gl.getUniformLocation(this.program, "u_pan");
    this.uZoom = gl.getUniformLocation(this.program, "u_zoom");
    this.uTexture = gl.getUniformLocation(this.program, "u_texture");
    this.uViewMode = gl.getUniformLocation(this.program, "u_view_mode");
    this.uCheckerSize = gl.getUniformLocation(this.program, "u_checker_size");
  }

  public resize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.cssWidth = Math.max(1, cssWidth);
    this.cssHeight = Math.max(1, cssHeight);
    this.dpr = Math.max(1, dpr);

    const canvas = this.gl.canvas as HTMLCanvasElement;
    const pixelW = Math.max(1, Math.round(this.cssWidth * this.dpr));
    const pixelH = Math.max(1, Math.round(this.cssHeight * this.dpr));
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }
    this.gl.viewport(0, 0, pixelW, pixelH);
  }

  public uploadFrame(rgba: Uint8Array, width: number, height: number): void {
    this.texture.upload(rgba, width, height);
    this.hasTexture = true;
  }

  public clearTexture(): void {
    this.hasTexture = false;
    this.gl.clearColor(0.05, 0.05, 0.07, 1.0);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  public render(
    viewMode: ViewMode,
    zoom: number,
    panX: number,
    panY: number
  ): void {
    const gl = this.gl;
    gl.clearColor(0.05, 0.05, 0.07, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (!this.hasTexture) return;

    const { width: imgW, height: imgH } = this.texture.getSize();
    if (imgW <= 0 || imgH <= 0) return;

    this.texture.setFilterForZoom(zoom);
    this.texture.bind(0);

    gl.useProgram(this.program);
    gl.uniform2f(this.uViewportSize, this.cssWidth, this.cssHeight);
    gl.uniform2f(this.uImageSize, imgW, imgH);
    gl.uniform2f(this.uPan, panX, panY);
    gl.uniform1f(this.uZoom, zoom);
    gl.uniform1i(this.uTexture, 0);
    gl.uniform1i(this.uViewMode, viewMode);
    gl.uniform1f(this.uCheckerSize, 12.0 * this.dpr);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }

  public dispose(): void {
    const gl = this.gl;
    this.texture.dispose();
    gl.deleteBuffer(this.vbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}
