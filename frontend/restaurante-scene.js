/* ==========================================================================
   Simulab · Escenografía Vista de Dron (Canvas 2D) — Escenario Restaurante
   ==========================================================================
   Renderizado cenital realista con las 5 zonas mínimas del documento:
   1. Escenografía general (acera, árboles, terraza, pisos, muros, salida)
   2. Área de espera (recepción/hostess, sillones, fila de espera)
   3. Barra (barra de bebidas, taburetes, cafetera, bartender)
   4. Área de mesas (c = 4 a 20 mesas dinámicas, comensales y meseros)
   5. Cocina (estufas, isla de preparación, pase, refrigeradores, chefs)
   ========================================================================== */
(function (root) {
  "use strict";

  const ANCHO_LOGICO = 1200;
  const ALTO_LOGICO = 700;

  const COLORES_COMENSAL = [
    "#4f46e5",
    "#0891b2",
    "#db2777",
    "#059669",
    "#d97706",
    "#7c3aed",
    "#2563eb",
    "#e11d48",
    "#0d9488",
  ];

  function roundRectPath(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  class EscenaRestaurante {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.c = 6;
      this.tipoCola = "infinita";
      this.limiteCola = null;
      this.mostrarEtiquetas = true;
      this.tiempoAnim = 0;

      // Posiciones de mesas calculadas para el c actual
      this.layoutMesas = [];
      // Actores visuales animados (comensales caminando/sentados/saliendo/rechazados)
      this.comensales = new Map();
      // Meseros y personal del restaurante
      this.meseros = [
        { id: 1, x: 780, y: 260, tx: 885, ty: 260, progreso: 0, mesaObjetivo: null, bandeja: false },
        { id: 2, x: 540, y: 420, tx: 360, ty: 230, progreso: 0.4, mesaObjetivo: null, bandeja: true },
      ];
      this.chefs = [
        { x: 1030, y: 185, baseX: 1030, baseY: 185, fase: 0.2 },
        { x: 965, y: 310, baseX: 965, baseY: 310, fase: 2.1 },
      ];
      this.bartender = { x: 165, y: 210, fase: 0 };

      this._recalcularMesas(this.c);
    }

    configurar({ c, tipoCola, limiteCola }) {
      const cambioC = c !== this.c;
      this.c = c;
      this.tipoCola = tipoCola;
      this.limiteCola = limiteCola;
      if (cambioC) {
        this._recalcularMesas(c);
      }
    }

    reiniciarActores() {
      this.comensales.clear();
    }

    _recalcularMesas(c) {
      const zona = { x: 395, y: 95, w: 495, h: 495 };
      let cols = 3;
      let rows = 2;
      if (c <= 4) {
        cols = 2;
        rows = 2;
      } else if (c <= 6) {
        cols = 3;
        rows = 2;
      } else if (c <= 9) {
        cols = 3;
        rows = 3;
      } else if (c <= 12) {
        cols = 4;
        rows = 3;
      } else if (c <= 16) {
        cols = 4;
        rows = 4;
      } else {
        cols = 5;
        rows = 4;
      }

      const cellW = zona.w / cols;
      const cellH = zona.h / rows;
      const radio = Math.min(cellW, cellH) * 0.22;

      this.layoutMesas = [];
      for (let i = 0; i < c; i += 1) {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const cx = zona.x + cellW * (col + 0.5);
        const cy = zona.y + cellH * (row + 0.5);
        this.layoutMesas.push({
          id: i + 1,
          x: cx,
          y: cy,
          r: Math.max(18, Math.min(31, radio)),
          esRedonda: i % 2 === 0 || c > 12,
        });
      }
    }

    _posicionCola(idx) {
      // Fila organizada dentro del área de espera (x: 118..340, y: 455..590)
      const cols = 5;
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      return {
        x: 325 - col * 38,
        y: 475 + row * 40,
      };
    }

    sincronizar(estado, notificaciones, dtReal) {
      this.tiempoAnim += dtReal;

      // Procesar notificaciones recientes del motor discreto
      if (Array.isArray(notificaciones)) {
        for (const ev of notificaciones) {
          const color = COLORES_COMENSAL[ev.clienteId % COLORES_COMENSAL.length];
          if (ev.tipo === "cola") {
            const pos = this._posicionCola(Math.max(0, (ev.posicionCola || 1) - 1));
            this.comensales.set(ev.clienteId, {
              id: ev.clienteId,
              color,
              x: 205,
              y: 665,
              tx: pos.x,
              ty: pos.y,
              estado: "en_cola",
              mesaId: null,
              alfa: 1,
              timer: 0,
            });
          } else if (ev.tipo === "sentado") {
            const mesa = this.layoutMesas.find((m) => m.id === ev.mesaId);
            const existente = this.comensales.get(ev.clienteId);
            const tx = mesa ? mesa.x : 600;
            const ty = mesa ? mesa.y - (mesa.r + 13) : 300;
            if (existente) {
              existente.estado = "atendiendo";
              existente.mesaId = ev.mesaId;
              existente.tx = tx;
              existente.ty = ty;
            } else {
              this.comensales.set(ev.clienteId, {
                id: ev.clienteId,
                color,
                x: 205,
                y: 665,
                tx,
                ty,
                estado: "atendiendo",
                mesaId: ev.mesaId,
                alfa: 1,
                timer: 0,
              });
            }
          } else if (ev.tipo === "salida") {
            const c = this.comensales.get(ev.clienteId);
            if (c) {
              c.estado = "saliendo";
              c.mesaId = null;
              c.tx = 795;
              c.ty = 678;
              c.timer = 0;
            }
          } else if (ev.tipo === "rechazado") {
            this.comensales.set(ev.clienteId, {
              id: ev.clienteId,
              color,
              x: 205,
              y: 665,
              tx: 130,
              ty: 680,
              estado: "rechazado",
              mesaId: null,
              alfa: 1,
              timer: 0,
            });
          }
        }
      }

      // Actualizar posiciones de quienes permanecen en cola
      if (estado && Array.isArray(estado.colaIds)) {
        estado.colaIds.forEach((cid, idx) => {
          const actor = this.comensales.get(cid);
          if (actor && actor.estado === "en_cola") {
            const pos = this._posicionCola(idx);
            actor.tx = pos.x;
            actor.ty = pos.y;
          }
        });
      }

      // Interpolar movimiento suave de comensales
      const vel = Math.min(1, dtReal * 5.2);
      for (const [id, actor] of this.comensales.entries()) {
        actor.x = lerp(actor.x, actor.tx, vel);
        actor.y = lerp(actor.y, actor.ty, vel);
        if (actor.estado === "saliendo" || actor.estado === "rechazado") {
          actor.timer += dtReal;
          if (actor.timer > 1.3) {
            actor.alfa = Math.max(0, 1 - (actor.timer - 1.3) / 0.9);
          }
          if (actor.timer > 2.2) {
            this.comensales.delete(id);
          }
        }
      }

      // Animar personal (chefs, bartender, meseros)
      this.bartender.y = 210 + Math.sin(this.tiempoAnim * 1.4) * 58;
      this.chefs[0].y = 185 + Math.sin(this.tiempoAnim * 1.9 + 0.5) * 45;
      this.chefs[1].x = 1020 + Math.cos(this.tiempoAnim * 1.5) * 45;

      const mesasOcupadas = (estado?.mesas || []).filter((m) => m.ocupada);
      for (let i = 0; i < this.meseros.length; i += 1) {
        const w = this.meseros[i];
        w.progreso += dtReal * 0.45;
        if (w.progreso >= 1) {
          w.progreso = 0;
          w.x = w.tx;
          w.y = w.ty;
          w.bandeja = !w.bandeja;
          if (w.bandeja && mesasOcupadas.length > 0) {
            const pick = mesasOcupadas[(i + Math.floor(this.tiempoAnim)) % mesasOcupadas.length];
            const lm = this.layoutMesas.find((m) => m.id === pick.id);
            w.tx = lm ? lm.x + lm.r + 12 : 640;
            w.ty = lm ? lm.y + 8 : 300;
          } else {
            w.tx = i === 0 ? 895 : 355;
            w.ty = i === 0 ? 255 + Math.sin(this.tiempoAnim) * 60 : 210;
          }
        } else {
          w.x = lerp(w.x, w.tx, dtReal * 2.4);
          w.y = lerp(w.y, w.ty, dtReal * 2.4);
        }
      }
    }

    _paleta() {
      const oscuro = document.documentElement.dataset.tema === "oscuro";
      if (oscuro) {
        return {
          oscuro: true,
          exterior: "#090f1d",
          acera: "#162033",
          aceraLinea: "#24324a",
          calle: "#050914",
          pisoSalon: "#1b2436",
          maderaLinea: "rgba(148, 163, 184, 0.08)",
          pisoEspera: "#182235",
          pisoBarra: "#151d2e",
          pisoCocina: "#131b2b",
          cocinaGrid: "rgba(148, 163, 184, 0.07)",
          muro: "#334155",
          muroBorde: "#475569",
          textoZona: "rgba(226, 232, 240, 0.85)",
          etiquetaBg: "rgba(15, 23, 42, 0.88)",
          etiquetaBorde: "rgba(99, 102, 241, 0.45)",
          mesaLibre: "#1e293b",
          mesaLibreBorde: "#34d399",
          mesaOcupada: "#2e2a5e",
          mesaOcupadaBorde: "#818cf8",
          silla: "#334155",
          barraTapa: "#293548",
          acero: "#475569",
          aceroBrillo: "#64748b",
          sombra: "rgba(2, 6, 23, 0.55)",
          texto: "#f1f5f9",
          textoSuave: "#94a3b8",
        };
      }
      return {
        oscuro: false,
        exterior: "#d8e3d2",
        acera: "#e2e8f0",
        aceraLinea: "#cbd5e1",
        calle: "#64748b",
        pisoSalon: "#f5ebd9",
        maderaLinea: "rgba(161, 118, 72, 0.14)",
        pisoEspera: "#eef2f7",
        pisoBarra: "#e9e5df",
        pisoCocina: "#f1f5f9",
        cocinaGrid: "rgba(100, 116, 139, 0.11)",
        muro: "#334155",
        muroBorde: "#1e293b",
        textoZona: "#1e293b",
        etiquetaBg: "rgba(255, 255, 255, 0.9)",
        etiquetaBorde: "rgba(79, 70, 229, 0.35)",
        mesaLibre: "#ffffff",
        mesaLibreBorde: "#10b981",
        mesaOcupada: "#eef2ff",
        mesaOcupadaBorde: "#4f46e5",
        silla: "#8b5e3c",
        barraTapa: "#7c4a2d",
        acero: "#cbd5e1",
        aceroBrillo: "#94a3b8",
        sombra: "rgba(15, 23, 42, 0.16)",
        texto: "#0f172a",
        textoSuave: "#64748b",
      };
    }

    render(estado) {
      const ctx = this.ctx;
      if (!ctx) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(ANCHO_LOGICO * dpr);
      const targetH = Math.round(ALTO_LOGICO * dpr);
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      const pal = this._paleta();

      this._dibujarEscenografiaGeneral(ctx, pal);
      this._dibujarBarra(ctx, pal);
      this._dibujarAreaEspera(ctx, pal, estado);
      this._dibujarCocina(ctx, pal);
      this._dibujarAreaMesas(ctx, pal, estado);
      this._dibujarPersonal(ctx, pal);
      this._dibujarComensales(ctx, pal);
      if (this.mostrarEtiquetas) {
        this._dibujarEtiquetasZonas(ctx, pal, estado);
      }
      this._dibujarHUDDron(ctx, pal);

      ctx.restore();
    }

    _dibujarEscenografiaGeneral(ctx, pal) {
      // Fondo exterior (jardines y calle perimetral)
      ctx.fillStyle = pal.exterior;
      ctx.fillRect(0, 0, ANCHO_LOGICO, ALTO_LOGICO);

      // Franja de calle inferior y acera
      ctx.fillStyle = pal.calle;
      ctx.fillRect(0, 668, ANCHO_LOGICO, 32);
      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = 2;
      ctx.setLineDash([18, 14]);
      ctx.beginPath();
      ctx.moveTo(0, 684);
      ctx.lineTo(ANCHO_LOGICO, 684);
      ctx.stroke();
      ctx.setLineDash([]);

      // Acera peatonal
      ctx.fillStyle = pal.acera;
      ctx.fillRect(0, 632, ANCHO_LOGICO, 36);
      ctx.strokeStyle = pal.aceraLinea;
      ctx.lineWidth = 1;
      for (let x = 0; x < ANCHO_LOGICO; x += 48) {
        ctx.beginPath();
        ctx.moveTo(x, 632);
        ctx.lineTo(x, 668);
        ctx.stroke();
      }

      // Franja verde izquierda (paisajismo)
      ctx.fillStyle = pal.oscuro ? "#0d1f1a" : "#b8d4a8";
      ctx.fillRect(14, 24, 60, 598);

      // Sombra general del edificio del restaurante
      ctx.fillStyle = pal.sombra;
      roundRectPath(ctx, 88, 42, 1094, 596, 12);
      ctx.fill();

      // Piso principal · Área de mesas (madera cálida)
      ctx.fillStyle = pal.pisoSalon;
      roundRectPath(ctx, 84, 38, 1090, 594, 10);
      ctx.fill();

      // Tablones de madera horizontales en salón
      ctx.strokeStyle = pal.maderaLinea;
      ctx.lineWidth = 1;
      for (let y = 52; y < 628; y += 18) {
        ctx.beginPath();
        ctx.moveTo(370, y);
        ctx.lineTo(912, y);
        ctx.stroke();
      }

      // Piso Barra (arriba izquierda)
      ctx.fillStyle = pal.pisoBarra;
      ctx.fillRect(90, 44, 280, 340);

      // Piso Área de espera (abajo izquierda)
      ctx.fillStyle = pal.pisoEspera;
      ctx.fillRect(90, 384, 280, 242);

      // Piso Cocina (arriba derecha)
      ctx.fillStyle = pal.pisoCocina;
      ctx.fillRect(912, 44, 256, 480);
      ctx.strokeStyle = pal.cocinaGrid;
      for (let x = 912; x <= 1168; x += 24) {
        ctx.beginPath();
        ctx.moveTo(x, 44);
        ctx.lineTo(x, 524);
        ctx.stroke();
      }
      for (let y = 44; y <= 524; y += 24) {
        ctx.beginPath();
        ctx.moveTo(912, y);
        ctx.lineTo(1168, y);
        ctx.stroke();
      }

      // Baños / Zona de servicio (abajo derecha)
      ctx.fillStyle = pal.oscuro ? "#141d2e" : "#e7edf5";
      ctx.fillRect(912, 524, 256, 102);
      this._dibujarBanos(ctx, pal);

      // Muros exteriores con puertas de Entrada y Salida
      ctx.strokeStyle = pal.muro;
      ctx.lineWidth = 8;
      ctx.lineCap = "square";

      // Muro superior
      ctx.beginPath();
      ctx.moveTo(86, 40);
      ctx.lineTo(1172, 40);
      ctx.stroke();

      // Muro izquierdo
      ctx.beginPath();
      ctx.moveTo(86, 40);
      ctx.lineTo(86, 629);
      ctx.stroke();

      // Muro derecho
      ctx.beginPath();
      ctx.moveTo(1172, 40);
      ctx.lineTo(1172, 629);
      ctx.stroke();

      // Muro inferior con abertura ENTRADA (175..240) y SALIDA (760..830)
      ctx.beginPath();
      ctx.moveTo(86, 629);
      ctx.lineTo(174, 629);
      ctx.moveTo(242, 629);
      ctx.lineTo(758, 629);
      ctx.moveTo(832, 629);
      ctx.lineTo(1172, 629);
      ctx.stroke();

      // Tabiques interiores
      ctx.lineWidth = 5;
      // División espera / barra
      ctx.beginPath();
      ctx.moveTo(90, 384);
      ctx.lineTo(295, 384);
      // División barra-espera / salón (con paso amplio)
      ctx.moveTo(370, 44);
      ctx.lineTo(370, 145);
      ctx.moveTo(370, 290);
      ctx.lineTo(370, 430);
      ctx.moveTo(370, 565);
      ctx.lineTo(370, 626);
      // División cocina / salón (con pase y puerta)
      ctx.moveTo(912, 44);
      ctx.lineTo(912, 160);
      ctx.moveTo(912, 345);
      ctx.lineTo(912, 626);
      // División cocina / baños
      ctx.moveTo(912, 524);
      ctx.lineTo(1168, 524);
      ctx.stroke();

      // Toldos exteriores sobre Entrada y Salida
      this._dibujarToldo(ctx, 162, 626, 92, 22, "#4f46e5", "#eef2ff", "ENTRADA");
      this._dibujarToldo(ctx, 748, 626, 96, 22, "#0d9488", "#ecfdf5", "SALIDA");

      // Árboles decorativos exteriores (vista cenital)
      const arboles = [
        [44, 70, 24],
        [44, 210, 27],
        [44, 370, 23],
        [44, 535, 26],
        [1140, 16, 18],
        [1020, 16, 15],
      ];
      for (const [ax, ay, ar] of arboles) {
        this._dibujarArbol(ctx, ax, ay, ar, pal);
      }

      // Macetas interiores decorativas
      const macetas = [
        [108, 62],
        [350, 62],
        [890, 62],
        [890, 606],
        [392, 606],
      ];
      for (const [mx, my] of macetas) {
        ctx.fillStyle = pal.sombra;
        ctx.beginPath();
        ctx.arc(mx + 2, my + 2, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#b45309";
        ctx.beginPath();
        ctx.arc(mx, my, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#15803d";
        ctx.beginPath();
        ctx.arc(mx, my, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#22c55e";
        ctx.beginPath();
        ctx.arc(mx - 2, my - 2, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    _dibujarToldo(ctx, x, y, w, h, c1, c2, texto) {
      ctx.fillStyle = "rgba(15, 23, 42, 0.28)";
      ctx.fillRect(x + 3, y + 4, w, h);
      const franjas = 6;
      const fw = w / franjas;
      for (let i = 0; i < franjas; i += 1) {
        ctx.fillStyle = i % 2 === 0 ? c1 : c2;
        ctx.fillRect(x + i * fw, y, fw + 0.5, h);
      }
      ctx.strokeStyle = "rgba(15, 23, 42, 0.45)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x, y, w, h);

      ctx.fillStyle = "#0f172a";
      ctx.font = "bold 9px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(texto, x + w / 2, y + h + 11);
    }

    _dibujarArbol(ctx, x, y, r, pal) {
      ctx.fillStyle = pal.sombra;
      ctx.beginPath();
      ctx.arc(x + 4, y + 5, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = pal.oscuro ? "#14532d" : "#15803d";
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = pal.oscuro ? "#166534" : "#22c55e";
      ctx.beginPath();
      ctx.arc(x - r * 0.2, y - r * 0.18, r * 0.72, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = pal.oscuro ? "#22c55e" : "#4ade80";
      ctx.beginPath();
      ctx.arc(x - r * 0.28, y - r * 0.25, r * 0.36, 0, Math.PI * 2);
      ctx.fill();
    }

    _dibujarBanos(ctx, pal) {
      ctx.strokeStyle = pal.muro;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(1040, 524);
      ctx.lineTo(1040, 626);
      ctx.stroke();

      // Lavabos y sanitarios esquemáticos
      ctx.fillStyle = pal.oscuro ? "#334155" : "#ffffff";
      roundRectPath(ctx, 932, 540, 32, 22, 4);
      ctx.fill();
      roundRectPath(ctx, 976, 540, 32, 22, 4);
      ctx.fill();
      roundRectPath(ctx, 1060, 540, 32, 22, 4);
      ctx.fill();
      roundRectPath(ctx, 1108, 540, 32, 22, 4);
      ctx.fill();

      ctx.fillStyle = pal.textoSuave;
      ctx.font = "600 10px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("SANITARIOS", 1040, 608);
    }

    _dibujarBarra(ctx, pal) {
      // Estantería trasera de botellas
      ctx.fillStyle = pal.oscuro ? "#1e293b" : "#5c3a21";
      roundRectPath(ctx, 102, 74, 34, 240, 6);
      ctx.fill();
      // Botellas y cafetera espresso
      const coloresBotellas = ["#f59e0b", "#10b981", "#38bdf8", "#f43f5e", "#a855f7"];
      for (let i = 0; i < 8; i += 1) {
        ctx.fillStyle = coloresBotellas[i % coloresBotellas.length];
        ctx.beginPath();
        ctx.arc(119, 95 + i * 22, 5, 0, Math.PI * 2);
        ctx.fill();
      }
      // Máquina espresso
      ctx.fillStyle = pal.acero;
      roundRectPath(ctx, 106, 266, 26, 38, 4);
      ctx.fill();

      // Mostrador principal de la barra (en L)
      ctx.fillStyle = pal.sombra;
      roundRectPath(ctx, 198, 92, 46, 232, 10);
      ctx.fill();

      ctx.fillStyle = pal.barraTapa;
      roundRectPath(ctx, 194, 88, 46, 232, 10);
      ctx.fill();
      roundRectPath(ctx, 134, 88, 106, 36, 8);
      ctx.fill();

      // Veta / brillo de barra
      ctx.strokeStyle = "rgba(255,255,255,0.16)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(204, 100);
      ctx.lineTo(204, 308);
      ctx.stroke();

      // Taburetes de barra (6)
      for (let i = 0; i < 6; i += 1) {
        const sy = 128 + i * 34;
        ctx.fillStyle = pal.sombra;
        ctx.beginPath();
        ctx.arc(262, sy + 2, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = pal.oscuro ? "#475569" : "#334155";
        ctx.beginPath();
        ctx.arc(260, sy, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = pal.oscuro ? "#818cf8" : "#4f46e5";
        ctx.beginPath();
        ctx.arc(260, sy, 6.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    _dibujarAreaEspera(ctx, pal, estado) {
      // Podio de recepción / hostess cerca de la entrada
      ctx.fillStyle = pal.sombra;
      roundRectPath(ctx, 250, 560, 48, 30, 5);
      ctx.fill();
      ctx.fillStyle = pal.barraTapa;
      roundRectPath(ctx, 248, 558, 48, 30, 5);
      ctx.fill();
      // Libro de registro sobre podio
      ctx.fillStyle = "#f8fafc";
      ctx.fillRect(262, 565, 20, 14);

      // Hostess detrás del podio
      this._dibujarPersona(ctx, 272, 545, "#0891b2", 11, pal);

      // Sofás de espera junto a la pared izquierda
      ctx.fillStyle = pal.sombra;
      roundRectPath(ctx, 106, 422, 34, 130, 8);
      ctx.fill();
      ctx.fillStyle = pal.oscuro ? "#334155" : "#6366f1";
      roundRectPath(ctx, 104, 420, 34, 130, 8);
      ctx.fill();

      // Mesita auxiliar
      ctx.fillStyle = pal.oscuro ? "#475569" : "#d6b89c";
      roundRectPath(ctx, 148, 466, 22, 38, 4);
      ctx.fill();

      // Puestos visuales de cola (cuando hay límite Kq, muestra los cupos)
      if (this.tipoCola === "finita" && this.limiteCola !== null) {
        const mostrarCupos = Math.min(this.limiteCola, 15);
        for (let i = 0; i < mostrarCupos; i += 1) {
          const pos = this._posicionCola(i);
          const ocupado = estado && i < estado.enCola;
          ctx.strokeStyle = ocupado
            ? "rgba(245, 158, 11, 0.7)"
            : pal.oscuro
              ? "rgba(148, 163, 184, 0.25)"
              : "rgba(100, 116, 139, 0.28)";
          ctx.lineWidth = 1.5;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, 13, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }

    _dibujarCocina(ctx, pal) {
      // Mostrador de PASE (entre cocina y salón)
      ctx.fillStyle = pal.sombra;
      roundRectPath(ctx, 906, 168, 30, 170, 6);
      ctx.fill();
      ctx.fillStyle = pal.acero;
      roundRectPath(ctx, 904, 166, 30, 170, 6);
      ctx.fill();
      // Platos servidos esperando en el pase
      for (let i = 0; i < 3; i += 1) {
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(919, 198 + i * 48, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#f59e0b";
        ctx.beginPath();
        ctx.arc(919, 198 + i * 48, 4, 0, Math.PI * 2);
        ctx.fill();
      }

      // Línea de estufas / fogones (pared derecha)
      ctx.fillStyle = pal.acero;
      roundRectPath(ctx, 1102, 72, 54, 210, 6);
      ctx.fill();
      ctx.strokeStyle = pal.aceroBrillo;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(1102, 72, 54, 210);

      // 6 quemadores con brillo cálido
      for (let r = 0; r < 3; r += 1) {
        for (let col = 0; col < 2; col += 1) {
          const bx = 1117 + col * 24;
          const by = 102 + r * 58;
          ctx.fillStyle = "#1e293b";
          ctx.beginPath();
          ctx.arc(bx, by, 8.5, 0, Math.PI * 2);
          ctx.fill();
          const pulso = 0.55 + 0.35 * Math.sin(this.tiempoAnim * 4 + r + col);
          ctx.strokeStyle = `rgba(249, 115, 22, ${pulso})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(bx, by, 6, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // Isla central de preparación
      ctx.fillStyle = pal.sombra;
      roundRectPath(ctx, 996, 134, 56, 160, 8);
      ctx.fill();
      ctx.fillStyle = pal.acero;
      roundRectPath(ctx, 994, 132, 56, 160, 8);
      ctx.fill();
      // Tablas de picar
      ctx.fillStyle = "#d97706";
      roundRectPath(ctx, 1006, 152, 32, 42, 4);
      ctx.fill();
      ctx.fillStyle = "#059669";
      roundRectPath(ctx, 1006, 218, 32, 42, 4);
      ctx.fill();

      // Fregadero doble (abajo derecha cocina)
      ctx.fillStyle = pal.acero;
      roundRectPath(ctx, 1102, 310, 54, 110, 6);
      ctx.fill();
      ctx.fillStyle = pal.oscuro ? "#1e293b" : "#94a3b8";
      roundRectPath(ctx, 1110, 322, 36, 36, 4);
      ctx.fill();
      roundRectPath(ctx, 1110, 370, 36, 36, 4);
      ctx.fill();

      // Cámaras / Refrigeradores (abajo izquierda cocina)
      ctx.fillStyle = pal.aceroBrillo;
      roundRectPath(ctx, 938, 444, 105, 58, 6);
      ctx.fill();
      ctx.fillStyle = pal.texto;
      ctx.font = "bold 9px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("CÁMARA FRÍA", 990, 477);
    }

    _dibujarAreaMesas(ctx, pal, estado) {
      const estadoMesas = estado?.mesas || [];

      for (let i = 0; i < this.layoutMesas.length; i += 1) {
        const mesa = this.layoutMesas[i];
        const info = estadoMesas[i] || { ocupada: false, progreso: 0 };
        const r = mesa.r;

        // Sillas (4 alrededor)
        const offsets = [
          [0, -(r + 8)],
          [0, r + 8],
          [-(r + 8), 0],
          [r + 8, 0],
        ];
        for (const [ox, oy] of offsets) {
          ctx.fillStyle = pal.sombra;
          ctx.beginPath();
          ctx.arc(mesa.x + ox + 1.5, mesa.y + oy + 2, 7.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = pal.silla;
          ctx.beginPath();
          ctx.arc(mesa.x + ox, mesa.y + oy, 7.5, 0, Math.PI * 2);
          ctx.fill();
        }

        // Sombra de mesa
        ctx.fillStyle = pal.sombra;
        if (mesa.esRedonda) {
          ctx.beginPath();
          ctx.arc(mesa.x + 3, mesa.y + 4, r, 0, Math.PI * 2);
          ctx.fill();
        } else {
          roundRectPath(ctx, mesa.x - r + 3, mesa.y - r + 4, r * 2, r * 2, 8);
          ctx.fill();
        }

        // Superficie de mesa
        ctx.fillStyle = info.ocupada ? pal.mesaOcupada : pal.mesaLibre;
        ctx.strokeStyle = info.ocupada ? pal.mesaOcupadaBorde : pal.mesaLibreBorde;
        ctx.lineWidth = info.ocupada ? 2.8 : 2;
        if (mesa.esRedonda) {
          ctx.beginPath();
          ctx.arc(mesa.x, mesa.y, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else {
          roundRectPath(ctx, mesa.x - r, mesa.y - r, r * 2, r * 2, 8);
          ctx.fill();
          ctx.stroke();
        }

        // Progreso circular de atención
        if (info.ocupada && info.progreso > 0) {
          ctx.strokeStyle = "#f59e0b";
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.arc(
            mesa.x,
            mesa.y,
            r + 3.5,
            -Math.PI / 2,
            -Math.PI / 2 + Math.PI * 2 * clamp01(info.progreso)
          );
          ctx.stroke();
        }

        // Platos sobre la mesa cuando está ocupada
        if (info.ocupada) {
          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.arc(mesa.x, mesa.y - r * 0.48, 5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#f97316";
          ctx.beginPath();
          ctx.arc(mesa.x, mesa.y - r * 0.48, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }

        // Número de mesa
        ctx.fillStyle = pal.texto;
        ctx.font = `700 ${r < 22 ? 10 : 11}px system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(`M${mesa.id}`, mesa.x, mesa.y + (info.ocupada ? 4 : 0));
      }
      ctx.textBaseline = "alphabetic";
    }

    _dibujarPersona(ctx, x, y, colorRopa, radio, pal, esChef = false) {
      ctx.fillStyle = pal.sombra;
      ctx.beginPath();
      ctx.arc(x + 2, y + 2.5, radio, 0, Math.PI * 2);
      ctx.fill();

      // Hombros
      ctx.fillStyle = colorRopa;
      ctx.beginPath();
      ctx.ellipse(x, y, radio, radio * 0.72, 0, 0, Math.PI * 2);
      ctx.fill();

      // Cabeza
      ctx.fillStyle = esChef ? "#ffffff" : "#f1c27d";
      ctx.beginPath();
      ctx.arc(x, y, radio * 0.56, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(15, 23, 42, 0.35)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    _dibujarPersonal(ctx, pal) {
      // Bartender
      this._dibujarPersona(ctx, this.bartender.x, this.bartender.y, "#0f172a", 11, pal);

      // Chefs en cocina (blanco)
      for (const ch of this.chefs) {
        this._dibujarPersona(ctx, ch.x, ch.y, "#e2e8f0", 12, pal, true);
      }

      // Meseros circulando en el salón
      for (const m of this.meseros) {
        this._dibujarPersona(ctx, m.x, m.y, "#1e293b", 11, pal);
        if (m.bandeja) {
          ctx.fillStyle = "#cbd5e1";
          ctx.beginPath();
          ctx.arc(m.x + 8, m.y - 6, 5.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    _dibujarComensales(ctx, pal) {
      for (const actor of this.comensales.values()) {
        ctx.save();
        ctx.globalAlpha = actor.alfa;
        this._dibujarPersona(ctx, actor.x, actor.y, actor.color, 11, pal);

        if (actor.estado === "rechazado") {
          ctx.fillStyle = "#dc2626";
          roundRectPath(ctx, actor.x - 24, actor.y - 28, 48, 15, 4);
          ctx.fill();
          ctx.fillStyle = "#ffffff";
          ctx.font = "bold 8.5px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("SIN CUPO", actor.x, actor.y - 17.5);
        }
        ctx.restore();
      }
    }

    _dibujarEtiquetasZonas(ctx, pal, estado) {
      const colaTxt =
        this.tipoCola === "finita"
          ? `ÁREA DE ESPERA (${estado ? estado.enCola : 0}/${this.limiteCola})`
          : `ÁREA DE ESPERA (${estado ? estado.enCola : 0} en cola)`;

      const etiquetas = [
        { x: 230, y: 58, txt: "BARRA" },
        { x: 230, y: 405, txt: colaTxt },
        {
          x: 640,
          y: 58,
          txt: `ÁREA DE MESAS · ${estado ? estado.ocupadas : 0}/${this.c} ocupadas`,
        },
        { x: 1040, y: 58, txt: "COCINA" },
        { x: 54, y: 26, txt: "ESCENOGRAFÍA GENERAL" },
      ];

      ctx.font = "700 11px system-ui, sans-serif";
      for (const e of etiquetas) {
        const ancho = ctx.measureText(e.txt).width + 18;
        const rx = Math.max(10, e.x - ancho / 2);
        const ry = e.y - 12;
        ctx.fillStyle = pal.etiquetaBg;
        ctx.strokeStyle = pal.etiquetaBorde;
        ctx.lineWidth = 1.2;
        roundRectPath(ctx, rx, ry, ancho, 22, 11);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = pal.textoZona;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(e.txt, rx + ancho / 2, ry + 11.5);
      }
      ctx.textBaseline = "alphabetic";
    }

    _dibujarHUDDron(ctx, pal) {
      // Brújula / retícula superior derecha de cámara tipo dron
      const cx = 1140;
      const cy = 22;
      ctx.fillStyle = pal.etiquetaBg;
      ctx.strokeStyle = pal.etiquetaBorde;
      ctx.lineWidth = 1.2;
      roundRectPath(ctx, 1046, 8, 128, 26, 13);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#10b981";
      ctx.beginPath();
      ctx.arc(1062, 21, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = pal.texto;
      ctx.font = "700 10px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText("VISTA DRON · N↑", 1072, 24.5);
      void cx;
      void cy;
    }
  }

  root.EscenaRestaurante = EscenaRestaurante;
})(typeof globalThis !== "undefined" ? globalThis : this);
