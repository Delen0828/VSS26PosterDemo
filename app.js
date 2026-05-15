(function () {
  "use strict";

  const DATA_URL = "data/virexa_talmori_incHist_incPred_md5.json";
  const START_DATE = "05/01";
  const FORECAST_START = new Date(2025, 5, 1);
  const FORECAST_END = new Date(2025, 5, 30);
  const ALTERNATIVE_OPACITY = 0.2;
  const SHADE_OPACITY = 0.2;
  const CITY_A_COLOR = "#007bff";
  const CITY_B_COLOR = "#fd7e14";

  const HIDDEN_MILLISECOND_BUCKETS = new Set([
    4, 8, 10, 15, 18, 20, 21, 25, 32, 37,
    39, 43, 46, 52, 65, 72, 73, 77, 78, 79,
    80, 83, 84, 85, 87, 88, 89, 90, 94, 95
  ]);

  const CHART_CONFIG = {
    width: 400,
    height: 300,
    margin: { top: 20, right: 20, bottom: 40, left: 50 },
    colors: {
      stockA: CITY_A_COLOR,
      stockB: CITY_B_COLOR
    }
  };

  const TECHNIQUE_DETAILS = {
    ensemble: { alternatives: true, confidenceBounds: false },
    ci: { alternatives: false, confidenceBounds: true },
    combined: { alternatives: true, confidenceBounds: true }
  };

  const AUTO_TIMING = {
    initialDelayMs: 2000,
    transitionMs: 450,
    visibleMs: 1200,
    hiddenMs: 900
  };

  const appState = {
    technique: "ensemble",
    availability: "full",
    affordance: "hover",
    complexity: "one"
  };

  const chartSpecs = [
    { svgId: "plot-ensemble", controlsId: "controls-ensemble", technique: "ensemble" },
    { svgId: "plot-ci", controlsId: "controls-ci", technique: "ci" },
    { svgId: "plot-combined", controlsId: "controls-combined", technique: "combined" }
  ];

  let plots = [];

  function parseLocalDate(dateText) {
    const parts = String(dateText).split("-").map(Number);
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }

  function startDateToLocalDate(startDateText) {
    const parts = String(startDateText).split("/").map(Number);
    return new Date(2025, parts[0] - 1, parts[1]);
  }

  function dateKey(date) {
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0")
    ].join("-");
  }

  function isGlitchVisibleNow() {
    const millisecondBucket = Math.floor(new Date().getMilliseconds() / 10);
    return !HIDDEN_MILLISECOND_BUCKETS.has(millisecondBucket);
  }

  function setSelectedButton(group, value) {
    document.querySelectorAll(`[data-group="${group}"]`).forEach((button) => {
      button.classList.toggle("is-selected", button.dataset.value === value);
      button.setAttribute("aria-pressed", button.dataset.value === value ? "true" : "false");
    });
  }

  function preventViewportGestures() {
    ["gesturestart", "gesturechange", "gestureend"].forEach((eventName) => {
      document.addEventListener(eventName, (event) => event.preventDefault(), { passive: false });
    });

    document.addEventListener("touchmove", (event) => {
      if (event.touches.length > 1) {
        event.preventDefault();
      }
    }, { passive: false });

    document.addEventListener("dblclick", (event) => event.preventDefault(), { passive: false });
  }

  function preventAppSelection() {
    const app = document.querySelector(".poster-app");
    if (!app) return;

    ["contextmenu", "selectstart", "dragstart"].forEach((eventName) => {
      app.addEventListener(eventName, (event) => event.preventDefault(), { passive: false });
    });

    document.addEventListener("selectionchange", () => {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;

      const anchorNode = selection.anchorNode;
      const focusNode = selection.focusNode;
      const isAppSelection = [anchorNode, focusNode].some((node) => (
        node && app.contains(node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode)
      ));

      if (isAppSelection) {
        selection.removeAllRanges();
      }
    });
  }

  class DataProcessor {
    constructor(rawRows, startDateText) {
      this.rawRows = rawRows;
      this.startDateText = startDateText;
      this.sampledScenarios = DataProcessor.getFixedScenarios(rawRows);
    }

    static getFixedScenarios(rawRows) {
      const availableScenarios = new Set(
        rawRows
          .filter((row) => row.series === "prediction" && row.scenario)
          .map((row) => row.scenario)
      );
      return ["scenario_1", "scenario_2", "scenario_3", "scenario_4", "scenario_5"]
        .filter((scenario) => availableScenarios.has(scenario));
    }

    static getTValue95(sampleSize) {
      const values = {
        1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571,
        6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
        11: 2.201, 12: 2.179, 13: 2.160, 14: 2.145, 15: 2.131,
        16: 2.120, 17: 2.110, 18: 2.101, 19: 2.093, 20: 2.086,
        21: 2.080, 22: 2.074, 23: 2.069, 24: 2.064, 25: 2.060,
        26: 2.056, 27: 2.052, 28: 2.048, 29: 2.045, 30: 2.042
      };
      if (sampleSize <= 1) return 0;
      return values[sampleSize - 1] || 1.96;
    }

    static calculateMeanConfidenceBounds(prices) {
      const sampleSize = prices.length;
      const mean = prices.reduce((sum, value) => sum + value, 0) / sampleSize;

      if (sampleSize <= 1) {
        return { mean, lower: mean, upper: mean, marginOfError: 0, sampleSize };
      }

      const variance = prices.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / (sampleSize - 1);
      const standardDeviation = Math.sqrt(variance);
      const standardError = standardDeviation / Math.sqrt(sampleSize);
      const marginOfError = DataProcessor.getTValue95(sampleSize) * standardError;
      return {
        mean,
        lower: mean - marginOfError,
        upper: mean + marginOfError,
        marginOfError,
        sampleSize
      };
    }

    process() {
      const stockData = {
        A: this.processStock("A"),
        B: this.processStock("B")
      };

      return {
        stockData,
        realTimeAggregated: DataProcessor.calculateRealTimeAggregation(stockData),
        confidenceBounds: DataProcessor.calculateConfidenceBounds(stockData),
        globalYScale: [0, 100],
        sampledScenarios: this.sampledScenarios
      };
    }

    processStock(stock) {
      const filterDate = startDateToLocalDate(this.startDateText);
      const scenarioSet = new Set(this.sampledScenarios);

      const rows = this.rawRows.filter((row) => row.stock === stock);
      const historical = rows
        .filter((row) => row.series === "historical")
        .map((row) => ({ date: parseLocalDate(row.date), price: row.price }))
        .filter((row) => row.date >= filterDate)
        .sort((a, b) => a.date - b.date);

      const alternatives = rows
        .filter((row) => row.series === "prediction" && row.scenario && scenarioSet.has(row.scenario))
        .map((row) => ({ scenario: row.scenario, date: parseLocalDate(row.date), price: row.price }))
        .sort((a, b) => a.date - b.date);

      return { historical, alternatives };
    }

    static groupAlternativePricesByDate(alternatives) {
      const grouped = new Map();
      alternatives.forEach((point) => {
        const key = dateKey(point.date);
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(point.price);
      });
      return grouped;
    }

    static calculateRealTimeAggregation(stockData) {
      const aggregated = {};

      ["A", "B"].forEach((stock) => {
        const grouped = DataProcessor.groupAlternativePricesByDate(stockData[stock].alternatives);
        aggregated[stock] = Array.from(grouped.entries())
          .sort(([dateA], [dateB]) => dateA.localeCompare(dateB))
          .map(([date, prices]) => ({
            date: parseLocalDate(date),
            price: prices.reduce((sum, value) => sum + value, 0) / prices.length
          }));
      });

      return aggregated;
    }

    static calculateConfidenceBounds(stockData) {
      const bounds = {};

      ["A", "B"].forEach((stock) => {
        const grouped = DataProcessor.groupAlternativePricesByDate(stockData[stock].alternatives);
        bounds[stock] = Array.from(grouped.entries())
          .sort(([dateA], [dateB]) => dateA.localeCompare(dateB))
          .map(([date, prices]) => ({
            date: parseLocalDate(date),
            ...DataProcessor.calculateMeanConfidenceBounds(prices)
          }));
      });

      return bounds;
    }
  }

  class ChartRenderer {
    constructor(svgSelection, processedData) {
      this.svg = svgSelection;
      this.data = processedData;
      this.margin = CHART_CONFIG.margin;
      this.width = CHART_CONFIG.width - this.margin.left - this.margin.right;
      this.height = CHART_CONFIG.height - this.margin.top - this.margin.bottom;
      this.g = null;
      this.xScale = null;
      this.yScale = null;
    }

    setupBasicChart() {
      this.svg.selectAll("*").remove();
      this.svg.attr("viewBox", `0 0 ${CHART_CONFIG.width} ${CHART_CONFIG.height}`);
      this.g = this.svg.append("g")
        .attr("transform", `translate(${this.margin.left},${this.margin.top})`);
      this.createScales();
      this.addGrid();
      this.addAxes();
      this.addReferenceLine();
      this.renderHistoricalLines();
      return this.g;
    }

    createScales() {
      const allDates = [
        ...this.data.stockData.A.historical.map((row) => row.date),
        ...this.data.stockData.B.historical.map((row) => row.date),
        ...this.data.realTimeAggregated.A.map((row) => row.date),
        ...this.data.realTimeAggregated.B.map((row) => row.date)
      ];

      this.xScale = d3.scaleTime()
        .domain([d3.min(allDates), FORECAST_END])
        .range([0, this.width]);

      this.yScale = d3.scaleLinear()
        .domain(this.data.globalYScale)
        .range([this.height, 0]);
    }

    addGrid() {
      this.g.append("g")
        .attr("class", "grid")
        .attr("transform", `translate(0,${this.height})`)
        .call(d3.axisBottom(this.xScale).ticks(4).tickSize(-this.height).tickFormat(""));

      this.g.append("g")
        .attr("class", "grid")
        .call(d3.axisLeft(this.yScale).ticks(5).tickSize(-this.width).tickFormat(""));
    }

    addAxes() {
      this.g.append("g")
        .attr("class", "axis")
        .attr("transform", `translate(0,${this.height})`)
        .call(d3.axisBottom(this.xScale).ticks(4).tickFormat(d3.timeFormat("%m/%d")));

      this.g.append("g")
        .attr("class", "axis")
        .call(d3.axisLeft(this.yScale).ticks(5));
    }

    addReferenceLine() {
      const lineX = this.xScale(FORECAST_START);

      this.g.append("line")
        .attr("class", "vertical-reference-line")
        .attr("x1", lineX)
        .attr("x2", lineX)
        .attr("y1", 0)
        .attr("y2", this.height);

      this.g.append("text")
        .attr("class", "today-label")
        .attr("x", lineX)
        .attr("y", -5)
        .text("Today");
    }

    lineGenerator() {
      return d3.line()
        .x((row) => this.xScale(row.date))
        .y((row) => this.yScale(row.price))
        .curve(d3.curveMonotoneX);
    }

    areaGenerator() {
      return d3.area()
        .x((row) => this.xScale(row.date))
        .y0((row) => this.yScale(row.lower))
        .y1((row) => this.yScale(row.upper))
        .curve(d3.curveMonotoneX);
    }

    renderHistoricalLines() {
      const line = this.lineGenerator();

      ["A", "B"].forEach((stock) => {
        const color = stock === "A" ? CITY_A_COLOR : CITY_B_COLOR;
        this.g.append("path")
          .datum(this.data.stockData[stock].historical)
          .attr("class", `historical-line stock-${stock.toLowerCase()}-line`)
          .attr("fill", "none")
          .attr("stroke", color)
          .attr("d", line);
      });
    }
  }

  class PosterPlot {
    constructor(spec, processedData) {
      this.spec = spec;
      this.processedData = processedData;
      this.svg = d3.select(`#${spec.svgId}`);
      this.panel = this.svg.node().closest(".plot-panel");
      this.controlsElement = document.getElementById(spec.controlsId);
      this.detailTargets = this.createEmptyTargets();
      this.hoverZones = {};
      this.timers = [];
      this.glitchIntervals = new Map();
      this.autoStep = 0;
    }

    createEmptyTargets() {
      return {
        A: { alternatives: null, confidenceBounds: null },
        B: { alternatives: null, confidenceBounds: null }
      };
    }

    render(state) {
      this.cleanup();
      this.detailTargets = this.createEmptyTargets();
      this.hoverZones = {};
      this.autoStep = 0;
      this.controlsElement.replaceChildren();

      const renderer = new ChartRenderer(this.svg, this.processedData);
      const predictionGroup = renderer.setupBasicChart().append("g").attr("class", "predictions");
      const detailConfig = TECHNIQUE_DETAILS[this.spec.technique];

      if (detailConfig.confidenceBounds) {
        this.renderConfidenceBounds(renderer, predictionGroup);
      }

      if (detailConfig.alternatives) {
        this.renderAlternativeLines(renderer, predictionGroup);
      }

      this.renderAggregatedLines(renderer, predictionGroup);
      this.renderHoverZones(renderer, predictionGroup);
      this.applyInitialState(state);
      this.setupInteraction(state);
    }

    cleanup() {
      this.timers.forEach((timerId) => window.clearTimeout(timerId));
      this.timers = [];
      Array.from(this.glitchIntervals.keys()).forEach((key) => this.stopGlitch(key));
      this.svg.selectAll("*").interrupt();
      this.controlsElement.replaceChildren();
    }

    renderConfidenceBounds(renderer, predictionGroup) {
      const area = renderer.areaGenerator();

      ["A", "B"].forEach((stock) => {
        const color = stock === "A" ? CITY_A_COLOR : CITY_B_COLOR;
        const lastHistorical = this.lastHistoricalPoint(stock);
        const bounds = this.processedData.confidenceBounds[stock];
        if (!bounds || bounds.length === 0) return;

        const areaData = [
          { date: lastHistorical.date, lower: lastHistorical.price, upper: lastHistorical.price },
          ...bounds
        ];

        const path = predictionGroup.append("path")
          .datum(areaData)
          .attr("class", `confidence-bounds confidence-bounds-${stock.toLowerCase()}`)
          .attr("fill", color)
          .attr("opacity", 0)
          .attr("d", area);

        this.detailTargets[stock].confidenceBounds = path;
      });
    }

    renderAlternativeLines(renderer, predictionGroup) {
      const line = renderer.lineGenerator();

      ["A", "B"].forEach((stock) => {
        const color = stock === "A" ? CITY_A_COLOR : CITY_B_COLOR;
        const lastHistorical = this.lastHistoricalPoint(stock);
        const group = predictionGroup.append("g")
          .attr("class", `alternatives-group-${stock.toLowerCase()}`)
          .style("opacity", 0);

        const scenarios = new Map();
        this.processedData.stockData[stock].alternatives.forEach((point) => {
          if (!scenarios.has(point.scenario)) scenarios.set(point.scenario, []);
          scenarios.get(point.scenario).push(point);
        });

        this.processedData.sampledScenarios.forEach((scenario, index) => {
          const scenarioData = scenarios.get(scenario);
          if (!scenarioData || scenarioData.length === 0) return;
          const fullScenarioData = [lastHistorical, ...scenarioData];

          group.append("path")
            .datum(fullScenarioData)
            .attr("class", `prediction-line alternative-line scenario-${index} stock-${stock.toLowerCase()}-line`)
            .attr("fill", "none")
            .attr("stroke", color)
            .attr("stroke-width", 1.5)
            .attr("opacity", ALTERNATIVE_OPACITY)
            .attr("d", line);
        });

        this.detailTargets[stock].alternatives = group;
      });
    }

    renderAggregatedLines(renderer, predictionGroup) {
      const line = renderer.lineGenerator();

      ["A", "B"].forEach((stock) => {
        const color = stock === "A" ? CITY_A_COLOR : CITY_B_COLOR;
        const aggregatedData = this.processedData.realTimeAggregated[stock];
        if (!aggregatedData || aggregatedData.length === 0) return;

        predictionGroup.append("path")
          .datum([this.lastHistoricalPoint(stock), ...aggregatedData])
          .attr("class", `aggregated-line real-time-aggregated stock-${stock.toLowerCase()}-line`)
          .attr("stroke", color)
          .attr("fill", "none")
          .attr("d", line);
      });
    }

    renderHoverZones(renderer, predictionGroup) {
      const line = renderer.lineGenerator();

      ["A", "B"].forEach((stock) => {
        const aggregatedData = this.processedData.realTimeAggregated[stock];
        if (!aggregatedData || aggregatedData.length === 0) return;

        const zone = predictionGroup.append("path")
          .datum([this.lastHistoricalPoint(stock), ...aggregatedData])
          .attr("class", `hover-zone hover-zone-${stock.toLowerCase()}`)
          .attr("d", line);

        this.hoverZones[stock] = zone;
      });
    }

    applyInitialState(state) {
      this.setAllCityDetailsVisibility(false, 0);

      if (state.availability !== "static") {
        return;
      }

      if (state.complexity === "all") {
        this.setAllCityDetailsVisibility(true, 0);
      } else {
        this.setCityDetailVisibility("A", true, 0);
        this.setCityDetailVisibility("B", false, 0);
      }
    }

    setupInteraction(state) {
      if (state.availability === "static") return;

      if (state.affordance === "click") {
        this.renderClickControls(state);
        return;
      }

      if (state.affordance === "auto") {
        this.startAutoPlay(state);
        return;
      }

      this.bindHoverInteractions(state);
    }

    bindHoverInteractions(state) {
      let activeHoverCount = 0;
      let touchHoverActive = false;

      const showOneEnter = (stock) => {
        if (state.availability === "buggy") {
          this.startGlitch(`hover-${stock}`, (isVisible) => {
            this.setCityDetailVisibility(stock, isVisible, 0);
          });
          return;
        }
        this.setCityDetailVisibility(stock, true);
      };

      const showOneLeave = (stock) => {
        if (state.availability === "buggy") {
          this.stopGlitch(`hover-${stock}`);
        }
        this.setCityDetailVisibility(stock, false);
      };

      const showAllEnter = () => {
        activeHoverCount += 1;
        if (state.availability === "buggy") {
          if (activeHoverCount === 1) {
            this.startGlitch("hover-all", (isVisible) => {
              this.setAllCityDetailsVisibility(isVisible, 0);
            });
          }
          return;
        }
        this.setAllCityDetailsVisibility(true);
      };

      const showAllLeave = () => {
        activeHoverCount = Math.max(0, activeHoverCount - 1);
        if (activeHoverCount > 0) return;

        if (state.availability === "buggy") {
          this.stopGlitch("hover-all");
        }
        this.setAllCityDetailsVisibility(false);
      };

      ["A", "B"].forEach((stock) => {
        const zone = this.hoverZones[stock];
        if (!zone || zone.empty()) return;

        const enter = state.complexity === "all" ? showAllEnter : () => showOneEnter(stock);
        const leave = state.complexity === "all" ? showAllLeave : () => showOneLeave(stock);

        zone
          .on("pointerenter", (event) => {
            if (event.pointerType === "touch") return;
            enter();
          })
          .on("pointerleave", (event) => {
            if (event.pointerType === "touch") return;
            leave();
          })
          .on("pointerdown", (event) => {
            if (event.pointerType !== "touch" && event.pointerType !== "pen") return;
            event.preventDefault();
            touchHoverActive = true;
            const node = zone.node();
            if (node && node.setPointerCapture) {
              try {
                node.setPointerCapture(event.pointerId);
              } catch (error) {
                // Synthetic events used in tests may not register an active pointer.
              }
            }
            enter();
          })
          .on("pointerup pointercancel", (event) => {
            if (!touchHoverActive) return;
            event.preventDefault();
            touchHoverActive = false;
            leave();
          });
      });
    }

    renderClickControls(state) {
      const wrapper = document.createElement("div");
      wrapper.className = state.complexity === "all" ? "toggle-grid single" : "toggle-grid";
      this.controlsElement.appendChild(wrapper);

      const clickState = { A: false, B: false, all: false };

      const updateButtons = () => {
        wrapper.querySelectorAll(".plot-toggle").forEach((button) => {
          const stock = button.dataset.stock;
          const isActive = Boolean(clickState[stock]);
          button.classList.toggle("is-active", isActive);
          button.setAttribute("aria-pressed", isActive ? "true" : "false");
        });
      };

      const canBuggyClickRespond = () => state.availability !== "buggy" || isGlitchVisibleNow();

      if (state.complexity === "all") {
        const button = this.createToggleButton("Show all", "all");
        button.addEventListener("click", () => {
          if (!canBuggyClickRespond()) return;
          clickState.all = !clickState.all;
          this.setAllCityDetailsVisibility(clickState.all);
          updateButtons();
        });
        wrapper.appendChild(button);
        updateButtons();
        return;
      }

      ["A", "B"].forEach((stock) => {
        const button = this.createToggleButton(stock === "A" ? "City A" : "City B", stock);
        button.addEventListener("click", () => {
          if (!canBuggyClickRespond()) return;

          const nextValue = !clickState[stock];
          clickState.A = false;
          clickState.B = false;
          clickState[stock] = nextValue;
          this.setCityDetailVisibility("A", clickState.A);
          this.setCityDetailVisibility("B", clickState.B);
          updateButtons();
        });
        wrapper.appendChild(button);
      });

      updateButtons();
    }

    createToggleButton(label, stock) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "plot-toggle";
      button.dataset.stock = stock;
      button.setAttribute("aria-pressed", "false");
      button.textContent = label;
      return button;
    }

    startAutoPlay(state) {
      const schedule = (callback, delayMs) => {
        const timerId = window.setTimeout(callback, delayMs);
        this.timers.push(timerId);
      };

      const hideAll = () => {
        this.stopGlitch("auto-all");
        this.stopGlitch("auto-A");
        this.stopGlitch("auto-B");
        this.setAllCityDetailsVisibility(false, AUTO_TIMING.transitionMs);
      };

      const showAll = () => {
        if (state.availability === "buggy") {
          this.startGlitch("auto-all", (isVisible) => {
            this.setAllCityDetailsVisibility(isVisible, 0);
          });
          return;
        }
        this.setAllCityDetailsVisibility(true, AUTO_TIMING.transitionMs);
      };

      const showCity = (stock) => {
        if (state.availability === "buggy") {
          this.startGlitch(`auto-${stock}`, (isVisible) => {
            this.setCityDetailVisibility(stock, isVisible, 0);
          });
          return;
        }
        this.setCityDetailVisibility(stock, true, AUTO_TIMING.transitionMs);
      };

      const loopShowAll = () => {
        hideAll();
        showAll();
        schedule(() => {
          hideAll();
          schedule(loopShowAll, AUTO_TIMING.hiddenMs);
        }, AUTO_TIMING.visibleMs);
      };

      const loopShowOne = () => {
        const first = this.autoStep % 2 === 0 ? "A" : "B";
        const second = first === "A" ? "B" : "A";
        this.autoStep += 1;

        hideAll();
        showCity(first);
        this.setCityDetailVisibility(second, false, AUTO_TIMING.transitionMs);

        schedule(() => {
          this.stopGlitch(`auto-${first}`);
          this.setCityDetailVisibility(first, false, AUTO_TIMING.transitionMs);
          showCity(second);

          schedule(() => {
            hideAll();
            schedule(loopShowOne, AUTO_TIMING.hiddenMs);
          }, AUTO_TIMING.visibleMs);
        }, AUTO_TIMING.visibleMs);
      };

      schedule(state.complexity === "all" ? loopShowAll : loopShowOne, AUTO_TIMING.initialDelayMs);
    }

    startGlitch(key, onVisibilityChange) {
      this.stopGlitch(key);

      const apply = () => onVisibilityChange(isGlitchVisibleNow());
      apply();
      const intervalId = window.setInterval(apply, 10);
      this.glitchIntervals.set(key, { intervalId, onVisibilityChange });
    }

    stopGlitch(key) {
      const entry = this.glitchIntervals.get(key);
      if (!entry) return;
      window.clearInterval(entry.intervalId);
      entry.onVisibilityChange(false);
      this.glitchIntervals.delete(key);
    }

    setAllCityDetailsVisibility(isVisible, duration = 200) {
      this.setCityDetailVisibility("A", isVisible, duration);
      this.setCityDetailVisibility("B", isVisible, duration);
    }

    setCityDetailVisibility(stock, isVisible, duration = 200) {
      const target = this.detailTargets[stock];
      if (!target) return;

      if (target.alternatives) {
        target.alternatives.selectAll(".prediction-line")
          .attr("opacity", ALTERNATIVE_OPACITY);
        this.setSelectionOpacity(target.alternatives, isVisible ? 1 : 0, duration, "style");
      }

      if (target.confidenceBounds) {
        this.setSelectionOpacity(target.confidenceBounds, isVisible ? SHADE_OPACITY : 0, duration, "attr");
      }
    }

    setSelectionOpacity(selection, opacity, duration, mode) {
      selection.interrupt();

      if (duration <= 0) {
        if (mode === "style") {
          selection.style("opacity", opacity);
        } else {
          selection.attr("opacity", opacity);
        }
        return;
      }

      const transition = selection.transition().duration(duration);
      if (mode === "style") {
        transition.style("opacity", opacity);
      } else {
        transition.attr("opacity", opacity);
      }
    }

    lastHistoricalPoint(stock) {
      const historical = this.processedData.stockData[stock].historical;
      return historical[historical.length - 1];
    }
  }

  function renderAllPlots() {
    plots.forEach((plot) => {
      const isActive = plot.spec.technique === appState.technique;
      plot.panel.hidden = !isActive;

      if (isActive) {
        plot.render(appState);
      } else {
        plot.cleanup();
      }
    });
  }

  function initializeOptionControls() {
    document.querySelectorAll(".option-button").forEach((button) => {
      button.setAttribute("aria-pressed", button.classList.contains("is-selected") ? "true" : "false");
      button.addEventListener("click", () => {
        const group = button.dataset.group;
        const value = button.dataset.value;
        if (!group || !value || appState[group] === value) return;

        appState[group] = value;
        setSelectedButton(group, value);
        renderAllPlots();
      });
    });
  }

  async function initialize() {
    preventViewportGestures();
    preventAppSelection();
    initializeOptionControls();

    const response = await fetch(DATA_URL);
    if (!response.ok) {
      throw new Error(`Failed to load ${DATA_URL}: ${response.status}`);
    }

    const payload = await response.json();
    const rows = Array.isArray(payload) ? payload : payload.data;
    const processedData = new DataProcessor(rows, START_DATE).process();

    plots = chartSpecs.map((spec) => new PosterPlot(spec, processedData));
    renderAllPlots();
  }

  document.addEventListener("DOMContentLoaded", () => {
    initialize().catch((error) => {
      console.error(error);
      const grid = document.querySelector(".plots-grid");
      if (grid) {
        grid.textContent = "Unable to load the visualization.";
      }
    });
  });
}());
