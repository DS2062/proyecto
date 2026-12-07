(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);

  const state = {
    simulacion: null,
    escena: null,
    reporte: null,
    animId: null,
    ultimoFrameTs: null,
    estadoEjecucion: "idle", // idle | running | paused | stopped
    eventosPagina: 0,
    eventosPorPagina: 50,
    charts: { prob: null, evolucion: null },
    fuentesPDF: null,
  };

  const fmt4 = new Intl.NumberFormat("es-MX", {
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  });
  const fmtNum = new Intl.NumberFormat("es-MX", {
    maximumFractionDigits: 4,
  });
  const fmtPct = new Intl.NumberFormat("es-MX", {
    maximumFractionDigits: 2,
  });
  const fmtFecha = new Intl.DateTimeFormat("es-MX", {
    dateStyle: "medium",
    timeStyle: "short",
  });

  function escaparHTML(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function notificar(mensaje, tipo = "success") {
    const cont = $("#toastContainer");
    if (!cont || !window.bootstrap?.Toast) return;
    const clases = {
      success: "text-bg-success",
      danger: "text-bg-danger",
      warning: "text-bg-warning",
      info: "text-bg-primary",
    };
    const toast = document.createElement("div");
    toast.className = `toast align-items-center border-0 ${clases[tipo] || clases.info}`;
    toast.setAttribute("role", "alert");
    toast.innerHTML = `
      <div class="d-flex">
        <div class="toast-body"><span class="toast-text"></span></div>
        <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Cerrar"></button>
      </div>`;
    toast.querySelector(".toast-text").textContent = mensaje;
    cont.appendChild(toast);
    toast.addEventListener("hidden.bs.toast", () => toast.remove(), { once: true });
    window.bootstrap.Toast.getOrCreateInstance(toast, { delay: 4000 }).show();
  }

  function leerEntradaFormulario() {
    return {
      c: Number($("#cMesas").value),
      tipoCola: $("#tipoCola").value,
      limiteCola: $("#tipoCola").value === "finita" ? Number($("#limiteCola").value) : null,
      unidadTiempo: $("#unidadTiempo").value,
      lambda: Number(String($("#lambda").value).replace(",", ".")),
      mu: Number(String($("#mu").value).replace(",", ".")),
      semilla: $("#semilla").value.trim(),
    };
  }

  function limpiarErrores() {
    $("#formError").classList.add("d-none");
    $("#formError").textContent = "";
    ["cMesas", "limiteCola", "lambda", "mu", "semilla"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.remove("is-invalid");
    });
  }

  function mostrarErrorCampo(campo, mensaje) {
    const mapa = {
      c: "cMesas",
      limiteCola: "limiteCola",
      lambda: "lambda",
      mu: "mu",
      semilla: "semilla",
    };
    const input = document.getElementById(mapa[campo] || "");
    if (input) {
      input.classList.add("is-invalid");
      input.focus();
    }
    const err = $("#formError");
    err.textContent = mensaje;
    err.classList.remove("d-none");
  }

  function actualizarAyudasFormulario() {
    const tipoCola = $("#tipoCola").value;
    const finito = tipoCola === "finita";
    $("#grupoLimiteCola").classList.toggle("d-none", !finito);

    const c = Number($("#cMesas").value) || 6;
    const kq = Number($("#limiteCola").value) || 0;
    if (finito) {
      $("#equivalenciaCapacidad").textContent = `Capacidad total del sistema: N = c + Kq = ${c} + ${kq} = ${c + kq} comensales (${c} en mesas + ${kq} en espera).`;
    }

    const unidad = $("#unidadTiempo").value;
    const infoUnidad = window.RestauranteEngine.UNIDADES_TIEMPO[unidad] || window.RestauranteEngine.UNIDADES_TIEMPO.hora;
    $("#sufijoLambda").textContent = infoUnidad.etiqueta;
    $("#sufijoMu").textContent = infoUnidad.etiqueta;

    const lam = Number(String($("#lambda").value).replace(",", "."));
    const mu = Number(String($("#mu").value).replace(",", "."));
    if (lam > 0) {
      const mediaMin = (1 / lam) * infoUnidad.factorAMinutos;
      $("#ayudaLambda").textContent = `Tiempo medio entre arribos: 1/λ = ${fmtNum.format(mediaMin)} min simulados.`;
    } else {
      $("#ayudaLambda").textContent = "Ingresa λ > 0.";
    }

    if (mu > 0 && c >= 4) {
      const mediaServMin = (1 / mu) * infoUnidad.factorAMinutos;
      const rc = lam > 0 ? lam / (c * mu) : 0;
      $("#ayudaMu").textContent = `Tiempo medio de servicio: 1/μ = ${fmtNum.format(mediaServMin)} min sim${lam > 0 ? ` · ρ/c = ${fmtNum.format(rc)}` : ""}.`;
    } else {
      $("#ayudaMu").textContent = "Ingresa μ > 0.";
    }

    if (state.estadoEjecucion === "idle" && state.escena) {
      const cValido = Math.max(4, Math.min(20, Math.round(c) || 6));
      state.escena.configurar({
        c: cValido,
        tipoCola,
        limiteCola: finito ? Math.max(0, Math.round(kq) || 0) : null,
      });
      $("#liveMesas").textContent = `0 / ${cValido}`;
      state.escena.render(null);
    }
  }

  function formatearRelojReal(seg) {
    const tot = Math.floor(Math.max(0, seg));
    const m = Math.floor(tot / 60);
    const s = tot % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function formatearRelojSim(minSim) {
    const tot = Math.floor(Math.max(0, minSim));
    const h = Math.floor(tot / 60);
    const m = tot % 60;
    return `${String(h).padStart(2, "0")} h ${String(m).padStart(2, "0")} min`;
  }

  function actualizarControlesEstado() {
    const st = state.estadoEjecucion;
    const badge = $("#estadoBadge");
    badge.className = "rest-status-badge";
    if (st === "running") {
      badge.classList.add("is-running");
      badge.textContent = "En ejecución";
    } else if (st === "paused") {
      badge.classList.add("is-paused");
      badge.textContent = "Pausada";
    } else if (st === "stopped") {
      badge.classList.add("is-stopped");
      badge.textContent = "Detenida";
    } else {
      badge.classList.add("is-idle");
      badge.textContent = "Listo";
    }

    const bloqueadoForm = st === "running" || st === "paused";
    ["cMesas", "tipoCola", "limiteCola", "unidadTiempo", "lambda", "mu", "semilla"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.disabled = bloqueadoForm;
    });

    $("#btnIniciar").disabled = st === "running" || st === "paused";
    $("#btnPausar").disabled = st === "idle" || st === "stopped";
    $("#btnPausar").textContent = st === "paused" ? "Reanudar" : "Pausar";
    $("#btnDetener").disabled = st === "idle" || st === "stopped";

    $("#btnPDF").disabled = !state.reporte;
    $("#btnImprimir").disabled = !state.reporte;
  }

  function actualizarHUD(estadoSim) {
    if (!estadoSim) {
      $("#relojReal").textContent = "00:00";
      $("#relojSimulado").textContent = "00 h 00 min";
      const c = Math.max(4, Math.min(20, Number($("#cMesas").value) || 6));
      $("#liveMesas").textContent = `0 / ${c}`;
      $("#liveCola").textContent = "0";
      $("#liveSistema").textContent = "0";
      $("#liveConteos").textContent = "0 / 0 / 0";
      return;
    }
    $("#relojReal").textContent = formatearRelojReal(estadoSim.realSeconds);
    $("#relojSimulado").textContent = formatearRelojSim(estadoSim.simMin);
    const c = state.simulacion ? state.simulacion.config.c : 6;
    $("#liveMesas").textContent = `${estadoSim.ocupadas} / ${c}`;
    $("#liveCola").textContent =
      state.simulacion?.config.tipoCola === "finita"
        ? `${estadoSim.enCola} / ${state.simulacion.config.limiteCola}`
        : `${estadoSim.enCola}`;
    $("#liveSistema").textContent = `${estadoSim.enSistema}`;
    $("#liveConteos").textContent = `${estadoSim.totalLlegadas} / ${estadoSim.atendidos} / ${estadoSim.rechazados}`;
  }

  function loopAnimacion(ts) {
    if (state.estadoEjecucion !== "running" || !state.simulacion) {
      state.animId = null;
      return;
    }
    if (state.ultimoFrameTs === null) state.ultimoFrameTs = ts;
    const dtReal = Math.min(0.1, Math.max(0, (ts - state.ultimoFrameTs) / 1000));
    state.ultimoFrameTs = ts;

    state.simulacion.avanzar(dtReal);
    const est = state.simulacion.estadoActual();
    const notifs = state.simulacion.consumirNotificaciones();

    state.escena.sincronizar(est, notifs, dtReal);
    state.escena.render(est);
    actualizarHUD(est);

    state.animId = window.requestAnimationFrame(loopAnimacion);
  }

  function iniciarSimulacion(ev) {
    ev.preventDefault();
    limpiarErrores();
    let sim;
    try {
      sim = new window.RestauranteEngine.SimulacionRestaurante(leerEntradaFormulario());
    } catch (err) {
      mostrarErrorCampo(err.campo, err.message);
      return;
    }

    state.simulacion = sim;
    state.reporte = null;
    state.estadoEjecucion = "running";
    state.ultimoFrameTs = null;
    state.escena.reiniciarActores();
    state.escena.configurar(sim.config);

    $("#reporteVacio").classList.remove("d-none");
    $("#reporteContenido").classList.add("d-none");
    $("#eventosVacio").classList.remove("d-none");
    $("#eventosContenido").classList.add("d-none");
    $("#graficasVacio").classList.remove("d-none");
    $("#graficasContenido").classList.add("d-none");

    actualizarControlesEstado();
    actualizarHUD(sim.estadoActual());

    const tabDron = document.getElementById("tab-dron");
    if (tabDron && window.bootstrap?.Tab) {
      window.bootstrap.Tab.getOrCreateInstance(tabDron).show();
    }

    if (state.animId) window.cancelAnimationFrame(state.animId);
    state.animId = window.requestAnimationFrame(loopAnimacion);
    notificar("Simulación iniciada (escala 1 min real = 1 h simulada).", "info");
  }

  function pausarOReanudar() {
    if (!state.simulacion) return;
    if (state.estadoEjecucion === "running") {
      state.simulacion.pausada = true;
      state.estadoEjecucion = "paused";
      if (state.animId) window.cancelAnimationFrame(state.animId);
      state.animId = null;
    } else if (state.estadoEjecucion === "paused") {
      state.simulacion.pausada = false;
      state.estadoEjecucion = "running";
      state.ultimoFrameTs = null;
      state.animId = window.requestAnimationFrame(loopAnimacion);
    }
    actualizarControlesEstado();
  }

  function detenerSimulacion() {
    if (!state.simulacion || (state.estadoEjecucion !== "running" && state.estadoEjecucion !== "paused")) {
      return;
    }
    if (state.animId) window.cancelAnimationFrame(state.animId);
    state.animId = null;

    const reporte = state.simulacion.detener();
    const guardado = window.SimulabLocal.insertarRegistro("restaurante", reporte);
    reporte.id = guardado.id;
    state.reporte = reporte;
    state.estadoEjecucion = "stopped";
    state.eventosPagina = 0;

    renderReporte(reporte);
    renderEventos(reporte);
    renderGraficas(reporte);
    renderHistorial();
    actualizarControlesEstado();

    const tabReporte = document.getElementById("tab-reporte");
    if (tabReporte && window.bootstrap?.Tab) {
      window.bootstrap.Tab.getOrCreateInstance(tabReporte).show();
    }
    if (guardado.persistido === false) {
      notificar(
        "Reporte generado, pero el almacenamiento local está lleno: solo se conservará durante esta sesión. Elimina registros del historial para guardarlo de forma permanente.",
        "warning"
      );
    } else {
      notificar("Simulación detenida. Reporte generado y guardado localmente.", "success");
    }
  }

  function reiniciarSimulacion() {
    if (state.animId) window.cancelAnimationFrame(state.animId);
    state.animId = null;
    state.simulacion = null;
    state.reporte = null;
    state.estadoEjecucion = "idle";
    state.ultimoFrameTs = null;
    limpiarErrores();
    if (state.escena) {
      state.escena.reiniciarActores();
    }
    actualizarAyudasFormulario();
    actualizarHUD(null);
    actualizarControlesEstado();

    $("#reporteVacio").classList.remove("d-none");
    $("#reporteContenido").classList.add("d-none");
    $("#eventosVacio").classList.remove("d-none");
    $("#eventosContenido").classList.add("d-none");
    $("#graficasVacio").classList.remove("d-none");
    $("#graficasContenido").classList.add("d-none");
  }

  function cargarEjemplo() {
    reiniciarSimulacion();
    $("#cMesas").value = "6";
    $("#tipoCola").value = "finita";
    $("#limiteCola").value = "6";
    $("#unidadTiempo").value = "hora";
    $("#lambda").value = "24";
    $("#mu").value = "5";
    $("#semilla").value = "2026";
    actualizarAyudasFormulario();
    notificar("Ejemplo cargado: 6 mesas, cola con límite 6 (N = 12), λ = 24/h, μ = 5/h.", "info");
  }

  /* ========================================================================
     Renderizado del Reporte Estructurado
     ======================================================================== */

  function renderReporte(rep) {
    $("#reporteVacio").classList.add("d-none");
    $("#reporteContenido").classList.remove("d-none");

    const cfg = rep.configuracion;
    const m = rep.metricas;
    const teo = rep.teorico;
    const uTiempo = cfg.nombreTiempo;

    $("#reporteId").textContent = `Simulación #${rep.id ?? "—"}`;
    $("#reporteFecha").textContent = fmtFecha.format(new Date(rep.timestamp));
    $("#reporteModeloBadge").textContent = cfg.modeloEtiqueta;
    $("#printModelo").textContent = `Restaurante · ${cfg.modeloEtiqueta}`;
    $("#printFecha").textContent = fmtFecha.format(new Date(rep.timestamp));

    const advWrap = $("#reporteAdvertencias");
    advWrap.innerHTML = "";
    if (teo && !teo.estable && teo.advertencia) {
      advWrap.innerHTML = `<div class="alert alert-warning mb-0">${escaparHTML(teo.advertencia)}</div>`;
    } else if (rep.duracion.simMin < 10) {
      advWrap.innerHTML = `<div class="alert alert-info mb-0">Simulación corta (${fmtNum.format(rep.duracion.simMin)} min simulados). Para mayor convergencia hacia el modelo teórico M/M/c, deja correr la simulación más tiempo (ej. 30–60 s reales).</div>`;
    }

    const colaDesc =
      cfg.tipoCola === "finita"
        ? `Cola con límite Kq = ${cfg.limiteCola} (N = ${cfg.N})`
        : "Cola sin límite (∞)";
    $("#reporteResumenConfig").textContent =
      `Escenario Restaurante · ${cfg.c} mesas · ${colaDesc} · λ = ${cfg.lambda} ${cfg.unidadEtiqueta} · μ = ${cfg.mu} ${cfg.unidadEtiqueta} · Duración: ${formatearRelojReal(rep.duracion.realSeconds)} reales (${fmtNum.format(rep.duracion.simMin)} min / ${fmtNum.format(rep.duracion.simHoras)} h simuladas) · Semilla: ${cfg.semilla}.`;

    $("#kpiUtilizacion").textContent = `${fmtPct.format(m.utilizacion * 100)} %`;
    $("#kpiUtilizacionSub").textContent = `ρ sim = ${fmtNum.format(m.rhoSim)} · r = ${fmt4.format(m.utilizacion)}`;
    $("#kpiWq").textContent = `${fmtNum.format(m.Wq)} ${uTiempo}`;
    $("#kpiWqSub").textContent = `${fmtNum.format(m.WqMin)} min simulados`;
    $("#kpiWs").textContent = `${fmtNum.format(m.Ws)} ${uTiempo}`;
    $("#kpiWsSub").textContent = `${fmtNum.format(m.WsMin)} min simulados`;
    $("#kpiLq").textContent = fmtNum.format(m.Lq);
    $("#kpiLs").textContent = fmtNum.format(m.Ls);
    $("#kpiLambdas").textContent = `${fmtNum.format(m.lambdaEfectiva)} / ${fmtNum.format(m.lambdaPerdida)}`;
    $("#kpiLambdasSub").textContent = `${rep.conteo.aceptados} acept. · ${rep.conteo.rechazados} perd. (${cfg.unidadEtiqueta})`;
    $("#kpiActivos").textContent = fmtNum.format(m.servidoresActivos);
    $("#kpiInactivos").textContent = fmtNum.format(m.servidoresInactivos);

    const teoVal = (v, suf = "") => (teo && teo.estable && v !== undefined && v !== null ? `${fmtNum.format(v)}${suf}` : "N/A");
    const filasMetricas = [
      ["Factor de utilización del sistema", "u = ρ/c", `${fmt4.format(m.utilizacion)} (${fmtPct.format(m.utilizacion * 100)} %)`, teo?.estable ? `${fmt4.format(teo.utilizacion)} (${fmtPct.format(teo.utilizacion * 100)} %)` : "N/A"],
      ["Tiempo promedio en cola", `Wq (${uTiempo})`, `${fmtNum.format(m.Wq)} (${fmtNum.format(m.WqMin)} min)`, teo?.estable ? `${fmtNum.format(teo.Wq)} (${fmtNum.format(teo.WqMin)} min)` : "N/A"],
      ["Tiempo promedio en sistema", `Ws (${uTiempo})`, `${fmtNum.format(m.Ws)} (${fmtNum.format(m.WsMin)} min)`, teo?.estable ? `${fmtNum.format(teo.Ws)} (${fmtNum.format(teo.WsMin)} min)` : "N/A"],
      ["Cantidad promedio en cola", "Lq", fmtNum.format(m.Lq), teoVal(teo?.Lq)],
      ["Cantidad promedio en sistema", "Ls", fmtNum.format(m.Ls), teoVal(teo?.Ls)],
      ["Tasa efectiva de llegada", "λ efectiva", `${fmtNum.format(m.lambdaEfectiva)} ${cfg.unidadEtiqueta}`, teoVal(teo?.lambdaEfectiva, ` ${cfg.unidadEtiqueta}`)],
      ["Tasa de llegada perdida", "λ perdida", `${fmtNum.format(m.lambdaPerdida)} ${cfg.unidadEtiqueta}`, teoVal(teo?.lambdaPerdida, ` ${cfg.unidadEtiqueta}`)],
      ["Servidores activos promedio (mesas)", "c activos", fmtNum.format(m.servidoresActivos), teoVal(teo?.servidoresActivos)],
      ["Servidores inactivos promedio (mesas)", "c inactivos", fmtNum.format(m.servidoresInactivos), teoVal(teo?.servidoresInactivos)],
      ["Probabilidad sistema vacío (precisión 1e-4)", "P₀", fmt4.format(m.p0), teo?.estable ? fmt4.format(teo.p0) : "N/A"],
    ];

    $("#tablaMetricasReporte").innerHTML = filasMetricas
      .map(
        ([nom, sim, valS, valT]) => `
        <tr>
          <td>${escaparHTML(nom)}</td>
          <td><code>${escaparHTML(sim)}</code></td>
          <td class="text-end fw-semibold">${escaparHTML(valS)}</td>
          <td class="text-end">${escaparHTML(valT)}</td>
        </tr>`
      )
      .join("");

    const ta = rep.tiemposAleatorios.entreArribos;
    const ts = rep.tiemposAleatorios.servicio;
    $("#tablaAleatoriasReporte").innerHTML = [
      [`Tiempo entre arribos (${uTiempo})`, ta],
      [`Tiempo de servicio individual (${uTiempo})`, ts],
    ]
      .map(
        ([titulo, st]) => `
        <tr>
          <td>${escaparHTML(titulo)}</td>
          <td class="text-end">${st.n}</td>
          <td class="text-end">${fmtNum.format(st.mediaTeorica)}</td>
          <td class="text-end fw-semibold">${fmtNum.format(st.mediaSim)}</td>
          <td class="text-end">${fmtNum.format(st.desvSim)}</td>
          <td class="text-end">${fmtNum.format(st.min)}</td>
          <td class="text-end">${fmtNum.format(st.max)}</td>
          <td class="text-end">${fmtPct.format(st.errorRelPct)} %</td>
        </tr>`
      )
      .join("");

    const filasProb = rep.probabilidades.filas || [];
    $("#probTablaConteo").textContent = `n = 0 hasta k = ${rep.probabilidades.k} (${filasProb.length} estados)`;
    $("#tablaProbabilidadesReporte").innerHTML = filasProb
      .map(
        (f) => `
        <tr>
          <td><strong>${f.n}</strong></td>
          <td class="text-end">${fmtNum.format(f.tiempoMin)}</td>
          <td class="text-end fw-semibold">${f.pSim.toFixed(4)}</td>
          <td class="text-end">${f.acumSim.toFixed(4)}</td>
          <td class="text-end">${f.pTeo !== null ? f.pTeo.toFixed(4) : "—"}</td>
          <td class="text-end">${f.acumTeo !== null ? f.acumTeo.toFixed(4) : "—"}</td>
        </tr>`
      )
      .join("");

    const lecturas = [
      `Se simularon ${rep.conteo.totalLlegadas} comensales en ${fmtNum.format(rep.duracion.simMin)} minutos simulados (${formatearRelojReal(rep.duracion.realSeconds)} en tiempo real, escala 1 min real = 1 h sim).`,
      `En promedio estuvieron ocupadas ${fmtNum.format(m.servidoresActivos)} de las ${cfg.c} mesas disponibles (${fmtPct.format(m.utilizacion * 100)} % de utilización) y permanecieron libres ${fmtNum.format(m.servidoresInactivos)} mesas.`,
      `Los comensales esperaron un promedio de Wq = ${fmtNum.format(m.WqMin)} min en el área de espera y permanecieron Ws = ${fmtNum.format(m.WsMin)} min en el restaurante, con una cola promedio de Lq = ${fmtNum.format(m.Lq)} clientes.`,
      cfg.tipoCola === "finita"
        ? `Con cola limitada a Kq = ${cfg.limiteCola} (N = ${cfg.N}), se atendió a λ efectiva = ${fmtNum.format(m.lambdaEfectiva)} ${cfg.unidadEtiqueta} y se perdieron ${rep.conteo.rechazados} llegadas (λ perdida = ${fmtNum.format(m.lambdaPerdida)} ${cfg.unidadEtiqueta}).`
        : `Al operar con cola sin límite, todos los ${rep.conteo.aceptados} comensales ingresaron al sistema (λ efectiva = ${fmtNum.format(m.lambdaEfectiva)} ${cfg.unidadEtiqueta}, λ perdida = 0).`,
    ];
    $("#reporteInterpretacion").innerHTML = lecturas
      .map((txt) => `<li>${escaparHTML(txt)}</li>`)
      .join("");
  }

  /* ========================================================================
     Tiempos generados (Monte Carlo)
     ======================================================================== */

  function renderEventos(rep) {
    const eventos = rep.eventos || [];
    if (!eventos.length) {
      $("#eventosVacio").classList.remove("d-none");
      $("#eventosContenido").classList.add("d-none");
      return;
    }
    $("#eventosVacio").classList.add("d-none");
    $("#eventosContenido").classList.remove("d-none");
    $("#eventosConteo").textContent = `${eventos.length} comensales`;
    $("#eventosNota").textContent = `Tiempos generados por transformada inversa exponencial: t = −(1/tasa)·ln(u). Valores mostrados en minutos simulados y ${rep.configuracion.unidadEtiqueta}.`;

    const totalPags = Math.max(1, Math.ceil(eventos.length / state.eventosPorPagina));
    state.eventosPagina = Math.min(state.eventosPagina, totalPags - 1);
    const ini = state.eventosPagina * state.eventosPorPagina;
    const slice = eventos.slice(ini, ini + state.eventosPorPagina);

    const etiquetaEstado = {
      atendido: '<span class="badge text-bg-success">Atendido</span>',
      atendiendo: '<span class="badge text-bg-primary">En mesa</span>',
      en_cola: '<span class="badge text-bg-warning">En cola</span>',
      rechazado: '<span class="badge text-bg-danger">Rechazado</span>',
    };

    $("#tablaEventos").innerHTML = slice
      .map(
        (ev) => `
        <tr>
          <td><strong>#${ev.id}</strong></td>
          <td class="text-end"><code>${ev.uArribo.toFixed(4)}</code></td>
          <td class="text-end">${fmtNum.format(ev.tiempoEntreArribosMin)} min</td>
          <td class="text-end">${fmtNum.format(ev.llegadaMin)}</td>
          <td class="text-end">${ev.uServicio !== null ? `<code>${ev.uServicio.toFixed(4)}</code>` : "—"}</td>
          <td class="text-end">${ev.tiempoServicioMin !== null ? `${fmtNum.format(ev.tiempoServicioMin)} min` : "—"}</td>
          <td class="text-end">${ev.esperaColaMin !== null ? `${fmtNum.format(ev.esperaColaMin)} min` : "—"}</td>
          <td class="text-end">${ev.mesaId ? `M${ev.mesaId}` : "—"}</td>
          <td>${etiquetaEstado[ev.estado] || escaparHTML(ev.estado)}</td>
        </tr>`
      )
      .join("");

    const pagDiv = $("#eventosPaginacion");
    pagDiv.classList.toggle("d-none", totalPags <= 1);
    $("#eventosPagina").textContent = `Página ${state.eventosPagina + 1} de ${totalPags}`;
    $("#btnEventosAnterior").disabled = state.eventosPagina <= 0;
    $("#btnEventosSiguiente").disabled = state.eventosPagina >= totalPags - 1;
  }

  /* ========================================================================
     Gráficas Chart.js
     ======================================================================== */

  function destruirGraficas() {
    if (state.charts.prob) {
      state.charts.prob.destroy();
      state.charts.prob = null;
    }
    if (state.charts.evolucion) {
      state.charts.evolucion.destroy();
      state.charts.evolucion = null;
    }
  }

  function renderGraficas(rep) {
    if (!window.Chart || !rep) return;
    $("#graficasVacio").classList.add("d-none");
    $("#graficasContenido").classList.remove("d-none");
    destruirGraficas();

    const oscuro = document.documentElement.dataset.tema === "oscuro";
    const tickColor = oscuro ? "#cbd5e1" : "#64748b";
    const gridColor = oscuro ? "#1e293b" : "#e2e8f0";

    const filas = (rep.probabilidades?.filas || []).slice(0, 40);
    const labelsP = filas.map((f) => String(f.n));
    const datasetsP = [
      {
        label: "P(n) Simulada",
        data: filas.map((f) => f.pSim),
        backgroundColor: "rgba(79, 70, 229, 0.72)",
        borderColor: "#4f46e5",
        borderWidth: 1.5,
        borderRadius: 4,
      },
    ];
    if (rep.teorico?.estable) {
      datasetsP.push({
        label: "P(n) Teórica M/M/c",
        data: filas.map((f) => f.pTeo ?? 0),
        type: "line",
        borderColor: "#0d9488",
        backgroundColor: "#0d9488",
        borderWidth: 2.2,
        pointRadius: 3,
        tension: 0.2,
      });
    }

    state.charts.prob = new window.Chart($("#graficaProbabilidades"), {
      type: "bar",
      data: { labels: labelsP, datasets: datasetsP },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: { legend: { labels: { color: tickColor } } },
        scales: {
          x: { title: { display: true, text: "n (comensales en el sistema)", color: tickColor }, ticks: { color: tickColor }, grid: { color: gridColor } },
          y: { beginAtZero: true, title: { display: true, text: "Probabilidad P(n)", color: tickColor }, ticks: { color: tickColor }, grid: { color: gridColor } },
        },
      },
    });

    const serie = rep.serieTemporal || [];
    state.charts.evolucion = new window.Chart($("#graficaEvolucion"), {
      type: "line",
      data: {
        labels: serie.map((s) => `${fmtNum.format(s.tMin)} m`),
        datasets: [
          {
            label: "En sistema (Ns)",
            data: serie.map((s) => s.enSistema),
            borderColor: "#4f46e5",
            backgroundColor: "rgba(79, 70, 229, 0.1)",
            borderWidth: 2,
            pointRadius: 0,
            fill: true,
          },
          {
            label: "Mesas ocupadas",
            data: serie.map((s) => s.ocupadas),
            borderColor: "#059669",
            borderWidth: 2,
            pointRadius: 0,
          },
          {
            label: "En cola (Nq)",
            data: serie.map((s) => s.enCola),
            borderColor: "#d97706",
            borderWidth: 2,
            pointRadius: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: { legend: { labels: { color: tickColor } } },
        scales: {
          x: { ticks: { color: tickColor, maxTicksLimit: 10 }, grid: { color: gridColor } },
          y: { beginAtZero: true, ticks: { color: tickColor, precision: 0 }, grid: { color: gridColor } },
        },
      },
    });
  }

  /* ========================================================================
     Historial Local
     ======================================================================== */

  function renderHistorial() {
    if (!window.SimulabLocal) return;
    const { items, total } = window.SimulabLocal.listarRegistros("restaurante", 25, 0);
    $("#historialCount").textContent = String(total);
    const vacio = $("#historialVacio");
    const tabla = $("#historialTablaWrap");
    if (!items.length) {
      vacio.classList.remove("d-none");
      tabla.classList.add("d-none");
      $("#tablaHistorial").innerHTML = "";
      return;
    }
    vacio.classList.add("d-none");
    tabla.classList.remove("d-none");

    $("#tablaHistorial").innerHTML = items
      .map(
        (rep) => `
        <tr>
          <td>
            <strong>${escaparHTML(fmtFecha.format(new Date(rep.timestamp)))}</strong>
            <div class="small text-muted">#${rep.id}</div>
          </td>
          <td><span class="history-model">${escaparHTML(rep.configuracion.modeloEtiqueta)}</span></td>
          <td class="text-end">${rep.configuracion.c}</td>
          <td class="text-end">${fmtNum.format(rep.configuracion.lambda)}</td>
          <td class="text-end">${fmtNum.format(rep.configuracion.mu)}</td>
          <td class="text-end">${fmtPct.format(rep.metricas.utilizacion * 100)} %</td>
          <td class="text-end">${fmtNum.format(rep.metricas.Lq)}</td>
          <td class="text-end">
            <div class="history-actions">
              <button type="button" class="btn-table-action" data-accion="ver" data-id="${rep.id}" title="Abrir reporte">Ver</button>
              <button type="button" class="btn-table-action danger" data-accion="eliminar" data-id="${rep.id}" title="Eliminar">✕</button>
            </div>
          </td>
        </tr>`
      )
      .join("");
  }

  /* ========================================================================
     Exportación a PDF (jsPDF + autoTable) e Impresión
     ======================================================================== */

  async function cargarFuentesPDF() {
    if (state.fuentesPDF !== null) return state.fuentesPDF;
    try {
      const base = new URL("vendor/fonts/", document.baseURI);
      const cargar = async (archivo) => {
        const res = await fetch(new URL(archivo, base));
        if (!res.ok) throw new Error("font fetch error");
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) {
          bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        return window.btoa(bin);
      };
      const [normal, negrita] = await Promise.all([
        cargar("DejaVuSans.ttf"),
        cargar("DejaVuSans-Bold.ttf"),
      ]);
      state.fuentesPDF = { normal, negrita };
    } catch {
      state.fuentesPDF = false;
    }
    return state.fuentesPDF;
  }

  async function generarPDF() {
    const rep = state.reporte;
    if (!rep) return;
    const jsPDF = window.jspdf?.jsPDF;
    if (!jsPDF) {
      notificar("jsPDF no está disponible.", "danger");
      return;
    }

    const fuentes = await cargarFuentesPDF();
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4", compress: true });
    let unicode = false;
    if (fuentes) {
      try {
        doc.addFileToVFS("DejaVuSans.ttf", fuentes.normal);
        doc.addFont("DejaVuSans.ttf", "DejaVu", "normal");
        doc.addFileToVFS("DejaVuSans-Bold.ttf", fuentes.negrita);
        doc.addFont("DejaVuSans-Bold.ttf", "DejaVu", "bold");
        doc.setFont("DejaVu", "normal");
        unicode = true;
      } catch {
        unicode = false;
      }
    }
    const fuente = unicode ? "DejaVu" : "helvetica";
    const ancho = doc.internal.pageSize.getWidth();
    const cfg = rep.configuracion;
    const m = rep.metricas;
    const teo = rep.teorico;

    // Cabecera
    doc.setFillColor(15, 23, 42);
    doc.rect(0, 0, ancho, 28, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont(fuente, "bold");
    doc.setFontSize(16);
    doc.text("Simulab · Reporte de Simulación (Restaurante)", 14, 13);
    doc.setFont(fuente, "normal");
    doc.setFontSize(9);
    doc.setTextColor(203, 213, 225);
    doc.text(`${cfg.modeloEtiqueta} · ${fmtFecha.format(new Date(rep.timestamp))}`, 14, 21);

    const estilosTabla = {
      theme: "grid",
      styles: {
        font: fuente,
        fontSize: 8,
        cellPadding: 2,
        lineColor: [226, 232, 240],
        lineWidth: 0.1,
        textColor: [30, 41, 59],
      },
      headStyles: { fillColor: [79, 70, 229], textColor: [255, 255, 255], fontStyle: "bold" },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      margin: { left: 14, right: 14, bottom: 16 },
    };

    // Parámetros
    doc.autoTable({
      ...estilosTabla,
      startY: 34,
      head: [["Parámetro", "Valor"]],
      body: [
        ["Escenario", "Restaurante (Vista de dron · Mesas como servidores)"],
        ["Cantidad de mesas (c)", String(cfg.c)],
        ["Capacidad de cola", cfg.tipoCola === "finita" ? `Con límite Kq = ${cfg.limiteCola} (N = ${cfg.N})` : "Sin límite (infinita)"],
        ["Tasa de llegadas (Poisson)", `${cfg.lambda} ${cfg.unidadEtiqueta}`],
        ["Tasa de servicio (Exponencial)", `${cfg.mu} ${cfg.unidadEtiqueta}`],
        ["Escala y duración", `1 min real = 1 h sim · ${formatearRelojReal(rep.duracion.realSeconds)} reales (${fmtNum.format(rep.duracion.simMin)} min sim)`],
        ["Semilla Monte Carlo", String(cfg.semilla)],
      ],
    });

    // Métricas obligatorias
    let y = doc.lastAutoTable.finalY + 7;
    doc.setFont(fuente, "bold");
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text("Métricas Obligatorias del Sistema", 14, y);

    const uT = cfg.nombreTiempo;
    const valTeo = (v) => (teo?.estable && v !== null && v !== undefined ? fmtNum.format(v) : "N/A");
    doc.autoTable({
      ...estilosTabla,
      startY: y + 3,
      head: [["Métrica", "Simulado", "Teórico M/M/c"]],
      body: [
        ["Factor de utilización (u)", `${fmt4.format(m.utilizacion)} (${fmtPct.format(m.utilizacion * 100)}%)`, teo?.estable ? `${fmt4.format(teo.utilizacion)} (${fmtPct.format(teo.utilizacion * 100)}%)` : "N/A"],
        [`Tiempo promedio en cola Wq (${uT})`, `${fmtNum.format(m.Wq)} (${fmtNum.format(m.WqMin)} min)`, teo?.estable ? `${fmtNum.format(teo.Wq)} (${fmtNum.format(teo.WqMin)} min)` : "N/A"],
        [`Tiempo promedio en sistema Ws (${uT})`, `${fmtNum.format(m.Ws)} (${fmtNum.format(m.WsMin)} min)`, teo?.estable ? `${fmtNum.format(teo.Ws)} (${fmtNum.format(teo.WsMin)} min)` : "N/A"],
        ["Clientes promedio en cola (Lq)", fmtNum.format(m.Lq), valTeo(teo?.Lq)],
        ["Clientes promedio en sistema (Ls)", fmtNum.format(m.Ls), valTeo(teo?.Ls)],
        [`Tasa efectiva (${cfg.unidadEtiqueta})`, fmtNum.format(m.lambdaEfectiva), valTeo(teo?.lambdaEfectiva)],
        [`Tasa perdida (${cfg.unidadEtiqueta})`, fmtNum.format(m.lambdaPerdida), valTeo(teo?.lambdaPerdida)],
        ["Servidores activos promedio", fmtNum.format(m.servidoresActivos), valTeo(teo?.servidoresActivos)],
        ["Servidores inactivos promedio", fmtNum.format(m.servidoresInactivos), valTeo(teo?.servidoresInactivos)],
      ],
    });

    // Tiempos aleatorios
    y = doc.lastAutoTable.finalY + 7;
    if (y > 235) { doc.addPage(); y = 20; }
    doc.setFont(fuente, "bold");
    doc.text("Tiempos Aleatorios Generados (Monte Carlo Exponencial)", 14, y);
    const ta = rep.tiemposAleatorios.entreArribos;
    const ts = rep.tiemposAleatorios.servicio;
    doc.autoTable({
      ...estilosTabla,
      startY: y + 3,
      head: [["Variable", "n", "Media teo.", "Media sim.", "Desv.", "Min", "Max", "Err %"]],
      body: [
        [`Entre arribos (${uT})`, ta.n, fmtNum.format(ta.mediaTeorica), fmtNum.format(ta.mediaSim), fmtNum.format(ta.desvSim), fmtNum.format(ta.min), fmtNum.format(ta.max), `${fmtPct.format(ta.errorRelPct)}%`],
        [`Servicio indiv. (${uT})`, ts.n, fmtNum.format(ts.mediaTeorica), fmtNum.format(ts.mediaSim), fmtNum.format(ts.desvSim), fmtNum.format(ts.min), fmtNum.format(ts.max), `${fmtPct.format(ts.errorRelPct)}%`],
      ],
    });

    // Tabla de probabilidades n=0..k con precisión 1e-4
    y = doc.lastAutoTable.finalY + 7;
    if (y > 230) { doc.addPage(); y = 20; }
    doc.setFont(fuente, "bold");
    doc.text(`Tabla de Probabilidades (n = 0 hasta k = ${rep.probabilidades.k}, precisión 1e-4)`, 14, y);
    doc.autoTable({
      ...estilosTabla,
      startY: y + 3,
      head: [["n", "Tiempo (min)", "P(n) Sim.", "F(n) Sim.", "P(n) Teo.", "F(n) Teo."]],
      body: rep.probabilidades.filas.map((f) => [
        String(f.n),
        fmtNum.format(f.tiempoMin),
        f.pSim.toFixed(4),
        f.acumSim.toFixed(4),
        f.pTeo !== null ? f.pTeo.toFixed(4) : "-",
        f.acumTeo !== null ? f.acumTeo.toFixed(4) : "-",
      ]),
    });

    // Muestra de eventos generados
    if (rep.eventos && rep.eventos.length) {
      doc.addPage();
      doc.setFont(fuente, "bold");
      doc.text("Muestra de Tiempos Generados por Comensal (primeros 35)", 14, 18);
      doc.autoTable({
        ...estilosTabla,
        startY: 22,
        head: [["#", "u_arr", "T. arribo (min)", "u_srv", "T. serv (min)", "Espera (min)", "Mesa", "Estado"]],
        body: rep.eventos.slice(0, 35).map((ev) => [
          `#${ev.id}`,
          ev.uArribo.toFixed(4),
          fmtNum.format(ev.tiempoEntreArribosMin),
          ev.uServicio !== null ? ev.uServicio.toFixed(4) : "-",
          ev.tiempoServicioMin !== null ? fmtNum.format(ev.tiempoServicioMin) : "-",
          ev.esperaColaMin !== null ? fmtNum.format(ev.esperaColaMin) : "-",
          ev.mesaId ? `M${ev.mesaId}` : "-",
          ev.estado,
        ]),
      });
    }

    doc.save(`simulab-restaurante-${rep.id || "reporte"}.pdf`);
    notificar("PDF generado correctamente.", "success");
  }

  /* ========================================================================
     Inicialización
     ======================================================================== */

  function iniciar() {
    const canvas = $("#canvasRestaurante");
    state.escena = new window.EscenaRestaurante(canvas);

    $("#formRestaurante").addEventListener("submit", iniciarSimulacion);
    $("#btnPausar").addEventListener("click", pausarOReanudar);
    $("#btnDetener").addEventListener("click", detenerSimulacion);
    $("#btnReiniciar").addEventListener("click", reiniciarSimulacion);
    $("#btnEjemplo").addEventListener("click", cargarEjemplo);

    ["cMesas", "tipoCola", "limiteCola", "unidadTiempo", "lambda", "mu"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener("input", actualizarAyudasFormulario);
        el.addEventListener("change", actualizarAyudasFormulario);
      }
    });

    $("#switchEtiquetas").addEventListener("change", (e) => {
      state.escena.mostrarEtiquetas = e.target.checked;
      state.escena.render(state.simulacion ? state.simulacion.estadoActual() : null);
    });

    $("#btnEventosAnterior").addEventListener("click", () => {
      if (state.eventosPagina > 0 && state.reporte) {
        state.eventosPagina -= 1;
        renderEventos(state.reporte);
      }
    });
    $("#btnEventosSiguiente").addEventListener("click", () => {
      if (state.reporte) {
        state.eventosPagina += 1;
        renderEventos(state.reporte);
      }
    });

    $("#btnRefrescarHistorial").addEventListener("click", renderHistorial);
    $("#tablaHistorial").addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-accion]");
      if (!btn) return;
      const id = Number(btn.dataset.id);
      if (btn.dataset.accion === "ver") {
        const rep = window.SimulabLocal.obtenerRegistro("restaurante", id);
        if (rep) {
          state.reporte = rep;
          state.eventosPagina = 0;
          renderReporte(rep);
          renderEventos(rep);
          renderGraficas(rep);
          actualizarControlesEstado();
          const tabReporte = document.getElementById("tab-reporte");
          if (tabReporte && window.bootstrap?.Tab) {
            window.bootstrap.Tab.getOrCreateInstance(tabReporte).show();
          }
        }
      } else if (btn.dataset.accion === "eliminar") {
        window.SimulabLocal.eliminarRegistro("restaurante", id);
        renderHistorial();
        notificar(`Simulación #${id} eliminada del historial local.`, "info");
      }
    });

    $("#btnPDF").addEventListener("click", () => {
      void generarPDF();
    });
    $("#btnImprimir").addEventListener("click", () => {
      if (!state.reporte) return;
      window.print();
    });

    document.addEventListener("simulab:tema", () => {
      if (state.escena) {
        state.escena.render(state.simulacion ? state.simulacion.estadoActual() : null);
      }
      if (state.reporte) {
        renderGraficas(state.reporte);
      }
    });

    actualizarAyudasFormulario();
    actualizarControlesEstado();
    renderHistorial();
  }

  document.addEventListener("DOMContentLoaded", iniciar);
})();
