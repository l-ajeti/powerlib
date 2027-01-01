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
            description: "Voltage to hold, in per unit. Default 1."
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
          },
          x0xMax: {
            type: "number",
            description: "For faults to earth: reactance of the wider grid for currents that return through the earth (zero sequence), divided by the usual one. This is for the highest currents."
          },
          r0x0Max: {
            type: "number",
            description: "Resistance for such currents divided by their reactance. Default 0.1."
          },
          x0xMin: {
            type: "number",
            description: "The same as x0xMax for the lowest currents. Default: x0xMax."
          },
          r0x0Min: {
            type: "number",
            description: "The same as r0x0Max for the lowest currents. Default: r0x0Max."
          },
          ik1MaxKa: {
            type: "number",
            description: "In place of x0xMax: the highest current of a fault from one line to earth at this bus in kA. 0 if nothing is earthed."
          },
          ik1MinKa: {
            type: "number",
            description: "In place of x0xMin: the lowest one."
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
          neutralPercent: {
            type: "number",
            description: "Cross-section of the neutral in percent of that of a phase, so 53 for a cable with 3x95/50 mm². For equipment on a single phase, and for faults to earth up to 1 kV. Default 100."
          },
          endtempDegree: {
            type: "number",
            description: "Conductor temperature in degrees Celsius at the end of a short circuit, for the lowest currents. Default 80."
          },
          r0OhmPerKm: {
            type: "number",
            description: "For faults to earth, in place of neutralPercent: resistance per km for currents that return through the earth (zero sequence). Default up to 1 kV: 4 times rOhmPerKm."
          },
          x0OhmPerKm: {
            type: "number",
            description: "Reactance per km for such currents. Default up to 1 kV: 4 times xOhmPerKm."
          },
          c0NfPerKm: {
            type: "number",
            description: "Capacitance between a conductor and earth per km. Default: cNfPerKm for cables, and half of it for overhead lines."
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
          controlSide: {
            type: "string",
            enum: [
              "hv",
              "lv"
            ],
            description: "Makes the taps move by themselves to keep the voltage on this side between vmLowerPu and vmUpperPu. Usually \"lv\", even if the taps are on the other side."
          },
          vmLowerPu: {
            type: "number"
          },
          vmUpperPu: {
            type: "number",
            description: "More than one tap step above vmLowerPu."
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
          },
          vectorGroup: {
            type: "string",
            description: "How the windings are connected, such as \"Dyn5\". Faults to earth need it. An N stands for an earthed star point, so leave it out if that is not earthed. The number also sets shiftDegree, if that is not given."
          },
          vk0Percent: {
            type: "number",
            description: "Short-circuit voltage in percent for currents that return through the earth (zero sequence). Default: a little less than vkPercent."
          },
          vkr0Percent: {
            type: "number",
            description: "Resistive part of vk0Percent. Default: the same share as vkrPercent has in vkPercent."
          },
          mag0Percent: {
            type: "number",
            description: "Magnetising impedance for such currents, in percent of vk0Percent. It only matters without a delta winding. The core decides: 300 to 1000 is normal with three limbs, and 1000 to 10000 with five."
          },
          mag0Rx: {
            type: "number",
            description: "Resistance of mag0Percent divided by its reactance. Default 0."
          },
          si0HvPartial: {
            type: "number",
            description: "Share of vk0Percent on the high-voltage side, from 0 to 1. Default 0.5, or 1 with a zigzag winding there."
          },
          rnHvOhm: {
            type: "number",
            description: "Resistance in ohm between the star point of the high-voltage side and earth. Default 0."
          },
          xnHvOhm: {
            type: "number",
            description: "Reactance between them, such as that of a coil. Default 0."
          },
          rnLvOhm: {
            type: "number",
            description: "The same on the low-voltage side."
          },
          xnLvOhm: {
            type: "number"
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
          controlSide: {
            type: "string",
            enum: [
              "hv",
              "mv",
              "lv"
            ],
            description: "Makes the taps move by themselves to keep the voltage on this side between vmLowerPu and vmUpperPu. Usually \"lv\", even if the taps are on the other side."
          },
          vmLowerPu: {
            type: "number"
          },
          vmUpperPu: {
            type: "number",
            description: "More than one tap step above vmLowerPu."
          },
          tapAtStarPoint: {
            type: "boolean",
            description: "Whether the taps are behind the impedance of their winding, at the point where all three meet. Default false."
          },
          vectorGroup: {
            type: "string",
            description: "How the windings are connected, from high to low voltage, such as \"YNyn0d5\". Faults to earth need it. An N stands for an earthed star point. The numbers also set shiftMvDegree and shiftLvDegree, if those are not given."
          },
          vk0HvPercent: {
            type: "number",
            description: "vkHvPercent for currents that return through the earth (zero sequence). Default: a little less than vkHvPercent."
          },
          vk0MvPercent: {
            type: "number"
          },
          vk0LvPercent: {
            type: "number"
          },
          vkr0HvPercent: {
            type: "number",
            description: "Resistive part of vk0HvPercent. Default: the same share as vkrHvPercent has in vkHvPercent."
          },
          vkr0MvPercent: {
            type: "number"
          },
          vkr0LvPercent: {
            type: "number"
          },
          mag0Percent: {
            type: "number",
            description: "Magnetising impedance for such currents, in percent of vk0HvPercent. It only matters without a delta winding."
          },
          mag0Rx: {
            type: "number",
            description: "Resistance of mag0Percent divided by its reactance. Default 0."
          },
          rnHvOhm: {
            type: "number",
            description: "Resistance in ohm between the star point of the high-voltage winding and earth. Default 0."
          },
          xnHvOhm: {
            type: "number",
            description: "Reactance between them, such as that of a coil. Default 0."
          },
          rnMvOhm: {
            type: "number"
          },
          xnMvOhm: {
            type: "number"
          },
          rnLvOhm: {
            type: "number"
          },
          xnLvOhm: {
            type: "number"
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
            description: "Active power drawn in MW, so 0.05 for 50 kW. Only optional with mwhPerYear."
          },
          qMvar: {
            type: "number",
            description: "Reactive power drawn. Default 0."
          },
          scaling: {
            type: "number",
            description: "Multiplies both powers. Default 1."
          },
          phase: {
            type: "string",
            enum: [
              "L1",
              "L2",
              "L3",
              "a",
              "b",
              "c",
              "unknown"
            ],
            description: "The phase that it is on, such as for a car that charges with up to 4.6 kW. pMw is still all that it draws. Default: the power is spread evenly over all three. The letters a, b and c also work. If nobody knows the phase, \"unknown\" lets runUnknownPhases draw it by chance many times."
          },
          profile: {
            type: "string",
            description: "Name of the values that it follows in a time series, such as \"home\". They multiply both powers."
          },
          mwhPerYear: {
            type: "number",
            description: "Energy that it draws in a year. In a time series, it sets the size instead of pMw. For a single moment without pMw, the power is the average of the year."
          },
          constZPPercent: {
            type: "number",
            description: "Share of pMw with a constant impedance in percent, such as 100 for a heater. It changes with the square of the voltage, and pMw is what it draws at 1 pu. Default 0."
          },
          constIPPercent: {
            type: "number",
            description: "Share of pMw with a constant current in percent. It changes in proportion to the voltage. Default 0."
          },
          constZQPercent: {
            type: "number",
            description: "The same as constZPPercent for qMvar. Default 0."
          },
          constIQPercent: {
            type: "number",
            description: "The same as constIPPercent for qMvar. Default 0."
          }
        },
        required: [
          "bus"
        ],
        additionalProperties: false
      },
      description: "Power drawn from the grid, the same at any voltage unless its shares say otherwise."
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
            description: "Active power fed in, as a positive number in MW. Only optional with mwhPerYear."
          },
          qMvar: {
            type: "number",
            description: "Reactive power fed in. Default 0."
          },
          qCurve: {
            anyOf: [
              {
                type: "string",
                enum: [
                  "Q(V)",
                  "cosPhi(P)"
                ]
              },
              {
                type: "array",
                items: {
                  type: "array",
                  items: {
                    type: "number"
                  },
                  minItems: 2,
                  maxItems: 2
                }
              }
            ],
            description: "Lets an inverter set its reactive power by itself, in place of qMvar. \"Q(V)\" goes by the voltage at its bus, and \"cosPhi(P)\" by the power it feeds in, both as usual at low voltage in Germany. Or points of your own: a voltage in per unit, and what it feeds in there as a share of snMva, such as [[0.92, 0.44], [0.98, 0], [1.02, 0], [1.08, -0.44]]."
          },
          scaling: {
            type: "number",
            description: "Multiplies both powers. Default 1."
          },
          phase: {
            type: "string",
            enum: [
              "L1",
              "L2",
              "L3",
              "a",
              "b",
              "c",
              "unknown"
            ],
            description: "The phase that it is on, as for loads. At low voltage in Germany, solar can use a single one up to 4.6 kW."
          },
          profile: {
            type: "string",
            description: "Name of the values that it follows in a time series, such as \"solar south\". They multiply both powers."
          },
          mwhPerYear: {
            type: "number",
            description: "Energy that it feeds in during a year. In a time series, it sets the size instead of pMw. For a single moment without pMw, the power is the average of the year."
          },
          maxFeedInPercent: {
            type: "number",
            description: "The most that may reach the grid from its bus, in percent of pMw, such as 60. What the loads and batteries there draw comes first, and only the rest is held back. Several static generators at one bus share their limits. Default: no limit."
          },
          snMva: {
            type: "number",
            description: "Rated power in MVA, for qCurve and the highest short-circuit currents. Default: the power it feeds in."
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
            description: "What feeds a short circuit: \"current_source\" for anything behind an inverter, \"async\" for an asynchronous generator without one, and \"async_doubly_fed\" for one whose inverter only carries a part of the power, as in many wind turbines. Default \"current_source\"."
          },
          lrcPu: {
            type: "number",
            description: "For \"async\": its current with a locked rotor divided by the rated current, usually 4 to 8."
          },
          maxIkKa: {
            type: "number",
            description: "For \"async_doubly_fed\": the highest value of its current at any moment of a short circuit, in kA. Its maker knows it."
          },
          kappa: {
            type: "number",
            description: "For \"async_doubly_fed\": maxIkKa divided by the peaks of the current later on. Default 1.7."
          },
          rx: {
            type: "number",
            description: "For both of them: resistance divided by the reactance in a short circuit. Default 0.1."
          }
        },
        required: [
          "bus"
        ],
        additionalProperties: false
      },
      description: "Power fed into the grid without holding the voltage. Suits solar and wind."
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
          profile: {
            type: "string",
            description: "Name of the values that it follows in a time series. They multiply pMw."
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
    },
    earthingTransformers: {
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
          x0Ohm: {
            type: "number",
            description: "Its own reactance in ohm per phase for currents to earth (zero sequence). Default 0."
          },
          r0Ohm: {
            type: "number",
            description: "Its own resistance for them. Default 0."
          },
          rnOhm: {
            type: "number",
            description: "Resistance in ohm between its star point and earth. Default 0."
          },
          xnOhm: {
            type: "number",
            description: "Reactance between them, such as that of a coil. Default 0."
          }
        },
        required: [
          "bus"
        ],
        additionalProperties: false
      },
      description: "A transformer that only earths the grid at its bus, often through a coil or a resistor. It is for grids whose other transformers have no star point there, and only matters for faults to earth."
    },
    batteries: {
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
          capacityMwh: {
            type: "number",
            description: "Energy that it can hold and give back, in MWh, so 0.01 for 10 kWh."
          },
          snMva: {
            type: "number",
            description: "Highest power in MVA, both while it charges and while it feeds in. Default: half of capacityMwh, so 5 kVA for 10 kWh."
          },
          efficiencyPercent: {
            type: "number",
            description: "How much of the energy that goes in comes out again, in percent. Default 90."
          },
          charging: {
            type: "string",
            description: "How it fills up in a time series. \"own solar\" takes what the static generators at its bus make beyond what the loads there need, as soon as there is any. \"solar peak\" only takes the highest part of that, so that it gets full just in time. That eases the grid, and is the best case, because it knows the weather of the day. Hours such as \"00:00-05:00\" fill it up from the grid. At all other times, it covers what the loads need beyond the solar, and never feeds into the grid. Default \"own solar\"."
          },
          profile: {
            type: "string",
            description: "Name of the values that it follows in a time series, in place of charging. They are positive while it charges, and negative while it feeds in. They multiply pMw, or snMva without one."
          },
          phase: {
            type: "string",
            enum: [
              "L1",
              "L2",
              "L3",
              "a",
              "b",
              "c",
              "all",
              "unknown"
            ],
            description: "The phase that it is on, as for loads, or \"all\" if it uses all three. Default: that of the static generators at its bus, as if they shared an inverter."
          },
          pMw: {
            type: "number",
            description: "Active power at a single moment in MW: positive while it charges, and negative while it feeds in. Default 0."
          },
          qMvar: {
            type: "number",
            description: "Reactive power at a single moment, positive if it draws some. Default 0."
          },
          k: {
            type: "number",
            description: "Its short-circuit current divided by the rated current. Default 1.2, as usual for inverters."
          }
        },
        required: [
          "bus",
          "capacityMwh"
        ],
        additionalProperties: false
      },
      description: "A battery, such as the one of a home. Over time, it covers what the loads at its bus need, and charging says how it fills up. At a single moment, it only does what pMw says."
    }
  },
  required: [
    "buses",
    "externalGrids"
  ],
  additionalProperties: false
} as const;
