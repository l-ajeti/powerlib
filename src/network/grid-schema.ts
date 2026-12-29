// Written by tools/grid-schema.ts from equipment.ts. Run "npm run schema" after changing an input type.

/** JSON Schema of GridInput. Use it to check a stored grid, or to tell an AI model how to write one. */
export const gridSchema = {
  type: "object",
  properties: {
    name: {
      type: "string"
    },
    frequencyHz: {
      type: "number",
      description: "Default 50. North America uses 60."
    },
    transformerModel: {
      type: "string",
      enum: [
        "t",
        "pi"
      ],
      description: "Circuit used for transformers. Default \"t\"."
    },
    buses: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Refers to this item later. Two items of the same kind cannot share a name."
          },
          inService: {
            type: "boolean",
            description: "Default true."
          },
          vnKv: {
            type: "number",
            description: "Nominal voltage in kV, phase to phase, such as 20 or 0.4."
          }
        },
        required: [
          "name",
          "vnKv"
        ],
        additionalProperties: false
      },
      description: "A point where equipment connects, such as a busbar, a substation or a house connection."
    },
    externalGrids: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Refers to this item later. Two items of the same kind cannot share a name."
          },
          inService: {
            type: "boolean",
            description: "Default true."
          },
          bus: {
            type: "string",
            description: "Name of a bus."
          },
          vmPu: {
            type: "number",
            description: "Voltage to hold, in per unit of the bus nominal voltage. Default 1."
          },
          vaDegree: {
            type: "number",
            description: "Voltage angle in degrees. Default 0."
          },
          sScMaxMva: {
            type: "number",
            description: "Highest short-circuit power in MVA, for the highest short-circuit currents. The operator of that grid knows it."
          },
          sScMinMva: {
            type: "number",
            description: "Lowest short-circuit power in MVA, for the lowest short-circuit currents."
          },
          rxMax: {
            type: "number",
            description: "Resistance of the wider grid divided by its reactance, for the highest short-circuit currents. Default 0.1."
          },
          rxMin: {
            type: "number",
            description: "The same for the lowest short-circuit currents. Default: rxMax."
          }
        },
        required: [
          "bus"
        ],
        additionalProperties: false
      },
      description: "A connection to the wider grid. It holds the voltage and supplies whatever power is missing. Every grid needs one."
    },
    lines: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Refers to this item later. Two items of the same kind cannot share a name."
          },
          inService: {
            type: "boolean",
            description: "Default true."
          },
          fromBus: {
            type: "string",
            description: "Name of a bus."
          },
          toBus: {
            type: "string",
            description: "Name of a bus."
          },
          lengthKm: {
            type: "number"
          },
          stdType: {
            type: "string",
            description: "Name of a standard type, such as \"NA2XS2Y 1x150 RM/25 12/20 kV\". It fills in the values below."
          },
          rOhmPerKm: {
            type: "number",
            description: "Resistance per km, not of the whole line."
          },
          xOhmPerKm: {
            type: "number",
            description: "Reactance per km."
          },
          cNfPerKm: {
            type: "number",
            description: "Capacitance per km. 0 leaves it out."
          },
          gUsPerKm: {
            type: "number",
            description: "Leakage to earth per km. Default 0."
          },
          maxIKa: {
            type: "number",
            description: "Highest current of one circuit in kA, so 0.319 for 319 A. Without it there is no loading result."
          },
          df: {
            type: "number",
            description: "Derating factor applied to maxIKa. Default 1."
          },
          parallel: {
            type: "number",
            description: "Number of identical circuits in parallel. Default 1."
          },
          endtempDegree: {
            type: "number",
            description: "Conductor temperature in degrees Celsius at the end of a short circuit, for the lowest currents. Default 80."
          }
        },
        required: [
          "fromBus",
          "toBus",
          "lengthKm"
        ],
        additionalProperties: false
      },
      description: "An overhead line or cable between two buses of the same voltage. Needs a stdType, or rOhmPerKm, xOhmPerKm and cNfPerKm."
    },
    transformers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Refers to this item later. Two items of the same kind cannot share a name."
          },
          inService: {
            type: "boolean",
            description: "Default true."
          },
          hvBus: {
            type: "string",
            description: "Name of a bus."
          },
          lvBus: {
            type: "string",
            description: "Name of a bus."
          },
          stdType: {
            type: "string",
            description: "Name of a standard type, such as \"0.4 MVA 20/0.4 kV\". It fills in the nameplate values below."
          },
          snMva: {
            type: "number",
            description: "Rated power of one unit in MVA, so 0.4 for 400 kVA."
          },
          vnHvKv: {
            type: "number",
            description: "Rated voltage on the high-voltage side. It can differ a little from the nominal voltage of the bus."
          },
          vnLvKv: {
            type: "number",
            description: "Rated voltage on the low-voltage side."
          },
          vkPercent: {
            type: "number",
            description: "Short-circuit voltage in percent, usually 4 to 20."
          },
          vkrPercent: {
            type: "number",
            description: "Resistive part of the short-circuit voltage in percent."
          },
          pfeKw: {
            type: "number",
            description: "Iron losses of one unit in kW. Default 0."
          },
          i0Percent: {
            type: "number",
            description: "No-load current in percent of the rated current. Default 0."
          },
          shiftDegree: {
            type: "number",
            description: "How far the low-voltage side lags behind the high-voltage side, such as 150 for Dyn5. Default 0."
          },
          tapSide: {
            type: "string",
            enum: [
              "hv",
              "lv"
            ],
            description: "Which side has the tap changer."
          },
          tapPos: {
            type: "number",
            description: "Present tap position. Default: tapNeutral."
          },
          tapNeutral: {
            type: "number",
            description: "Tap position at which the rated voltages apply. Default 0."
          },
          tapMin: {
            type: "number"
          },
          tapMax: {
            type: "number"
          },
          tapStepPercent: {
            type: "number",
            description: "Voltage added per tap, in percent of the rated voltage."
          },
          tapStepDegree: {
            type: "number",
            description: "With \"Ratio\", the angle at which that voltage is added. With \"Ideal\", the phase shift per tap. Default 0."
          },
          tapChangerType: {
            type: "string",
            enum: [
              "Ratio",
              "Ideal"
            ],
            description: "\"Ratio\" changes the voltage. \"Ideal\" only shifts the phase. Default \"Ratio\"."
          },
          df: {
            type: "number",
            description: "Derating factor applied to snMva. Default 1."
          },
          parallel: {
            type: "number",
            description: "Number of identical units in parallel. Default 1."
          },
          oltc: {
            type: "boolean",
            description: "Whether it changes taps under load. Only for short circuits, and only if it belongs to a generator. Default false."
          },
          ptPercent: {
            type: "number",
            description: "Without oltc: how far its taps are off tapNeutral for good, in percent of the voltage. Default 0."
          }
        },
        required: [
          "hvBus",
          "lvBus"
        ],
        additionalProperties: false
      },
      description: "A transformer with two windings. Needs a stdType, or snMva, vnHvKv, vnLvKv, vkPercent and vkrPercent."
    },
    threeWindingTransformers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Refers to this item later. Two items of the same kind cannot share a name."
          },
          inService: {
            type: "boolean",
            description: "Default true."
          },
          hvBus: {
            type: "string",
            description: "Name of a bus."
          },
          mvBus: {
            type: "string",
            description: "Name of a bus."
          },
          lvBus: {
            type: "string",
            description: "Name of a bus."
          },
          stdType: {
            type: "string",
            description: "Name of a standard type, such as \"63/25/38 MVA 110/20/10 kV\". It fills in the nameplate values below."
          },
          snHvMva: {
            type: "number",
            description: "Rated power of each winding in MVA."
          },
          snMvMva: {
            type: "number"
          },
          snLvMva: {
            type: "number"
          },
          vnHvKv: {
            type: "number",
            description: "Rated voltage of each winding."
          },
          vnMvKv: {
            type: "number"
          },
          vnLvKv: {
            type: "number"
          },
          vkHvPercent: {
            type: "number",
            description: "Short-circuit voltage between high and medium voltage, in percent on the smaller of their two ratings."
          },
          vkMvPercent: {
            type: "number",
            description: "The same between medium and low voltage."
          },
          vkLvPercent: {
            type: "number",
            description: "The same between high and low voltage."
          },
          vkrHvPercent: {
            type: "number",
            description: "Resistive part of vkHvPercent."
          },
          vkrMvPercent: {
            type: "number"
          },
          vkrLvPercent: {
            type: "number"
          },
          pfeKw: {
            type: "number",
            description: "Iron losses in kW. Default 0."
          },
          i0Percent: {
            type: "number",
            description: "No-load current in percent of the rated current of the high-voltage winding. Default 0."
          },
          shiftMvDegree: {
            type: "number",
            description: "How far the medium-voltage side lags behind the high-voltage side. Default 0."
          },
          shiftLvDegree: {
            type: "number",
            description: "How far the low-voltage side lags behind the high-voltage side. Default 0."
          },
          tapSide: {
            type: "string",
            enum: [
              "hv",
              "mv",
              "lv"
            ],
            description: "Which winding has the tap changer."
          },
          tapPos: {
            type: "number",
            description: "Present tap position. Default: tapNeutral."
          },
          tapNeutral: {
            type: "number",
            description: "Tap position at which the rated voltages apply. Default 0."
          },
          tapMin: {
            type: "number"
          },
          tapMax: {
            type: "number"
          },
          tapStepPercent: {
            type: "number",
            description: "Voltage added per tap, in percent of the rated voltage."
          },
          tapStepDegree: {
            type: "number",
            description: "With \"Ratio\", the angle at which that voltage is added. With \"Ideal\", the phase shift per tap. Default 0."
          },
          tapChangerType: {
            type: "string",
            enum: [
              "Ratio",
              "Ideal"
            ],
            description: "\"Ratio\" changes the voltage. \"Ideal\" only shifts the phase. Default \"Ratio\"."
          },
          tapAtStarPoint: {
            type: "boolean",
            description: "Whether the taps are behind the impedance of their winding, at the point where all three meet. Default false."
          }
        },
        required: [
          "hvBus",
          "mvBus",
          "lvBus"
        ],
        additionalProperties: false
      },
      description: "A transformer with three windings. Needs a stdType, or the rated power and voltage of each winding and the short-circuit voltages between them."
    },
    loads: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Refers to this item later. Two items of the same kind cannot share a name."
          },
          inService: {
            type: "boolean",
            description: "Default true."
          },
          bus: {
            type: "string",
            description: "Name of a bus."
          },
          pMw: {
            type: "number",
            description: "Active power drawn in MW, so 0.05 for 50 kW."
          },
          qMvar: {
            type: "number",
            description: "Reactive power drawn. Default 0."
          },
          scaling: {
            type: "number",
            description: "Multiplies both powers. Default 1."
          }
        },
        required: [
          "bus",
          "pMw"
        ],
        additionalProperties: false
      },
      description: "Constant power drawn from the grid."
    },
    motors: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Refers to this item later. Two items of the same kind cannot share a name."
          },
          inService: {
            type: "boolean",
            description: "Default true."
          },
          bus: {
            type: "string",
            description: "Name of a bus."
          },
          pnMechMw: {
            type: "number",
            description: "Rated mechanical power in MW, so 0.2 for 200 kW."
          },
          cosPhi: {
            type: "number",
            description: "Power factor at present."
          },
          efficiencyPercent: {
            type: "number",
            description: "Efficiency at present, in percent. Default 100."
          },
          loadingPercent: {
            type: "number",
            description: "Mechanical power at present, in percent of pnMechMw. Default 100."
          },
          scaling: {
            type: "number",
            description: "Multiplies the power it draws. Default 1."
          },
          cosPhiN: {
            type: "number",
            description: "Rated power factor, for short circuits. Default: cosPhi."
          },
          efficiencyNPercent: {
            type: "number",
            description: "Rated efficiency in percent, for short circuits. Default: efficiencyPercent."
          },
          vnKv: {
            type: "number",
            description: "Rated voltage. Default: the nominal voltage of the bus."
          },
          lrcPu: {
            type: "number",
            description: "Starting current divided by the rated current, usually 4 to 8. The highest short-circuit currents need it."
          },
          rx: {
            type: "number",
            description: "Resistance divided by the reactance while it starts. Default: 0.42 up to 1 kV, and 0.1 above."
          }
        },
        required: [
          "bus",
          "pnMechMw",
          "cosPhi"
        ],
        additionalProperties: false
      },
      description: "A motor. It draws constant power like a load, and also feeds a short circuit nearby."
    },
    staticGenerators: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Refers to this item later. Two items of the same kind cannot share a name."
          },
          inService: {
            type: "boolean",
            description: "Default true."
          },
          bus: {
            type: "string",
            description: "Name of a bus."
          },
          pMw: {
            type: "number",
            description: "Active power fed in, as a positive number in MW."
          },
          qMvar: {
            type: "number",
            description: "Reactive power fed in. Default 0."
          },
          scaling: {
            type: "number",
            description: "Multiplies both powers. Default 1."
          },
          snMva: {
            type: "number",
            description: "Rated power in MVA, for the highest short-circuit currents. Default: the power it feeds in."
          },
          k: {
            type: "number",
            description: "Its short-circuit current divided by the rated current. Default 1.2, as usual for inverters."
          },
          generatorType: {
            type: "string",
            enum: [
              "current_source",
              "async",
              "async_doubly_fed"
            ],
            description: "\"current_source\" for anything behind an inverter. \"async\" and \"async_doubly_fed\" are wind turbines and others that feed the grid without one, so the highest short-circuit currents cannot be calculated. Default \"current_source\"."
          }
        },
        required: [
          "bus",
          "pMw"
        ],
        additionalProperties: false
      },
      description: "Constant power fed into the grid, without voltage control. Suits solar and wind."
    },
    generators: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Refers to this item later. Two items of the same kind cannot share a name."
          },
          inService: {
            type: "boolean",
            description: "Default true."
          },
          bus: {
            type: "string",
            description: "Name of a bus."
          },
          pMw: {
            type: "number",
            description: "Active power fed in, as a positive number in MW."
          },
          vmPu: {
            type: "number",
            description: "Voltage to hold, in per unit. Default 1."
          },
          minQMvar: {
            type: "number",
            description: "Lowest reactive power it can feed in. Below 0 it draws some."
          },
          maxQMvar: {
            type: "number",
            description: "Highest reactive power it can feed in."
          },
          slack: {
            type: "boolean",
            description: "Whether it supplies whatever power is missing, like an external grid. Then pMw does not count. Default false."
          },
          scaling: {
            type: "number",
            description: "Multiplies the active power. Default 1."
          },
          snMva: {
            type: "number",
            description: "Rated power in MVA. Short circuits need it, and xdssPu."
          },
          vnKv: {
            type: "number",
            description: "Rated voltage. Default: the nominal voltage of the bus."
          },
          xdssPu: {
            type: "number",
            description: "Subtransient reactance in per unit of the ratings, so 0.2 for 20%."
          },
          rdssOhm: {
            type: "number",
            description: "Subtransient resistance. Default: the usual share of the reactance."
          },
          cosPhi: {
            type: "number",
            description: "Rated power factor. Default 0.8."
          },
          pgPercent: {
            type: "number",
            description: "How far the generator runs above its rated voltage for good, in percent. Default 0."
          },
          powerStationTrafo: {
            type: "string",
            description: "Name of the transformer that connects only this generator to the grid, if it has one of its own."
          },
          k: {
            type: "number",
            description: "Only for an inverter that holds the voltage: its short-circuit current divided by the rated current. It does not need xdssPu then. 0 if it feeds no short circuit."
          }
        },
        required: [
          "bus",
          "pMw"
        ],
        additionalProperties: false
      },
      description: "A generator that holds the voltage at its bus by adjusting its reactive power."
    },
    shunts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Refers to this item later. Two items of the same kind cannot share a name."
          },
          inService: {
            type: "boolean",
            description: "Default true."
          },
          bus: {
            type: "string",
            description: "Name of a bus."
          },
          qMvar: {
            type: "number",
            description: "Reactive power drawn at rated voltage, per step. Negative for capacitors."
          },
          pMw: {
            type: "number",
            description: "Active power drawn at rated voltage, per step. Default 0."
          },
          vnKv: {
            type: "number",
            description: "Rated voltage. Default: the nominal voltage of the bus."
          },
          step: {
            type: "number",
            description: "Number of steps switched in. Default 1."
          }
        },
        required: [
          "bus",
          "qMvar"
        ],
        additionalProperties: false
      },
      description: "A capacitor bank, reactor or other constant impedance to earth."
    },
    switches: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Refers to this item later. Two items of the same kind cannot share a name."
          },
          bus: {
            type: "string",
            description: "Name of a bus."
          },
          toBus: {
            type: "string",
            description: "Name of another bus. A closed switch joins them."
          },
          line: {
            type: "string",
            description: "Name of a line that ends at bus. If the switch is open, the line still has voltage from its other end."
          },
          transformer: {
            type: "string",
            description: "Name of a transformer that ends at bus."
          },
          threeWindingTransformer: {
            type: "string",
            description: "Name of a transformer with three windings, one of them at bus."
          },
          closed: {
            type: "boolean",
            description: "Default true."
          }
        },
        required: [
          "bus"
        ],
        additionalProperties: false
      },
      description: "A switch between a bus and one of these: toBus, line, transformer or threeWindingTransformer. Lines and transformers are connected without a switch too."
    }
  },
  required: [
    "buses",
    "externalGrids"
  ],
  additionalProperties: false
} as const;
