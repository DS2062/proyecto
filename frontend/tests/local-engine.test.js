"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");

const SimulabLocal = require("../local-engine.js");
const Restaurante = require("../restaurante-engine.js");

test("M/M/1 infinito: fórmulas clásicas", () => {
  const r = SimulabLocal.calcularModeloMM1({
    modelo: "mm1_infinito",
    lambda: 8,
    mu: 10,
    nMax: 100,
  });
  const res = r.resultados;
  assert.ok(Math.abs(res.rho - 0.8) < 1e-6);
  assert.ok(Math.abs(res.p0 - 0.2) < 1e-6);
  assert.ok(Math.abs(res.Ls - 4) < 1e-6);
  assert.ok(Math.abs(res.Lq - 3.2) < 1e-6);
  assert.ok(Math.abs(res.Ws - 0.5) < 1e-6);
  assert.ok(Math.abs(res.Wq - 0.4) < 1e-6);
});

test("M/M/1 finito N=3 con ρ=1", () => {
  const r = SimulabLocal.calcularModeloMM1({
    modelo: "mm1_finito",
    lambda: 2,
    mu: 2,
    N: 3,
  });
  const res = r.resultados;
  assert.ok(Math.abs(res.p0 - 0.25) < 1e-6);
  assert.ok(Math.abs(res.Ls - 1.5) < 1e-6);
  assert.ok(Math.abs(res.pN - 0.25) < 1e-6);
});

test("M/M/c infinito: utilización y servidores activos", () => {
  const r = SimulabLocal.calcularModeloMMC({
    modelo: "mmc_infinito",
    lambda: 8,
    mu: 3,
    c: 4,
    nMax: 30,
  });
  const res = r.resultados;
  assert.ok(Math.abs(res.utilizacion - 2 / 3) < 1e-5);
  assert.ok(Math.abs(res.servidores_activos - 8 / 3) < 1e-5);
});

test("M/M/c finito N=8: rechazo y probabilidad de bloqueo", () => {
  const r = SimulabLocal.calcularModeloMMC({
    modelo: "mmc_finito",
    lambda: 8,
    mu: 3,
    c: 4,
    N: 8,
  });
  const res = r.resultados;
  assert.ok(res.lambda_perdida > 0);
  assert.ok(res.pN > 0 && res.pN < 1);
});

test("Monte Carlo con semilla fija es determinista", () => {
  const r = SimulabLocal.simularMontecarlo({
    distribucion: "poisson",
    modo_parametro: "global",
    parametro_global: 4,
    num_variables: 3,
    num_observaciones: 1000,
    semilla: 123,
  });
  assert.equal(r.resumen_global.media_teorica_promedio, 4);
  assert.equal(r.resumen_global.media_simulada_promedio, 3.97);
  assert.equal(r.resumen_global.cobertura_ic_pct, 100);
});

test("Restaurante: la simulación genera un reporte consistente", () => {
  const sim = new Restaurante.SimulacionRestaurante({
    c: 4,
    tipoCola: "infinita",
    lambda: 20,
    mu: 6,
    unidadTiempo: "hora",
    semilla: 42,
  });
  for (let i = 0; i < 600; i += 1) sim.avanzar(1);
  const rep = sim.detener();
  assert.ok(rep.conteo.totalLlegadas > 0);
  assert.ok(rep.conteo.atendidos > 0);
  assert.ok(rep.metricas.utilizacion > 0 && rep.metricas.utilizacion <= 1);
  assert.ok(Array.isArray(rep.probabilidades.filas));
  assert.ok(rep.probabilidades.filas.length > 0);
});

test("Al exceder la cuota se conserva el dato en sesión y se reporta no persistido", () => {
  const original = global.localStorage;
  global.localStorage = {
    _store: {},
    getItem(k) {
      return this._store[k] || null;
    },
    setItem(k, v) {
      if (v.length > 20) throw new Error("quota");
      this._store[k] = v;
    },
  };
  try {
    const r = SimulabLocal.insertarRegistro("restaurante", {
      eventos: [{ id: 1, estado: "atendido" }],
      serieTemporal: [{ tMin: 0, enSistema: 0, enCola: 0, ocupadas: 0 }],
      metricas: { utilizacion: 0.5 },
    });
    assert.equal(r.persistido, false);
    const items = SimulabLocal.listarRegistros("restaurante", 5, 0).items;
    assert.ok(Array.isArray(items[0].eventos));
  } finally {
    if (original === undefined) delete global.localStorage;
    else global.localStorage = original;
  }
});
