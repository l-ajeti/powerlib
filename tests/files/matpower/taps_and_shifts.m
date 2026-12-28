function mpc = taps_and_shifts
%TAPS_AND_SHIFTS  Tap changers at either end, phase shifters and shunts.

%% MATPOWER Case Format : Version 2
mpc.version = '2';

%%-----  Power Flow Data  -----%%
%% system MVA base
mpc.baseMVA = 50;

%% bus data
%	bus_i	type	Pd	Qd	Gs	Bs	area	Vm	Va	baseKV	zone	Vmax	Vmin
mpc.bus = [
	1	3	0	0	0	0	1	1	0	220	1	1.1	0.9;
	2	1	12	3	0	0	1	1	0	110	1	1.1	0.9;
	3	1	8	2.5	0	-3	1	1	0	20	1	1.1	0.9;
	4	1	15	-2	1.5	8	1	1	0	110	1	1.1	0.9;
	5	1	9	4	0	0	1	1	0	110	1	1.1	0.9;
	6	1	5	1	0	0	1	1	0	20	1	1.1	0.9;
	7	1	-6	0.5	0	0	1	1	0	20	1	1.1	0.9;
];

%% generator data
%	bus	Pg	Qg	Qmax	Qmin	Vg	mBase	status	Pmax	Pmin
mpc.gen = [
	1	0	0	300	-300	1.03	100	1	500	0;
];

%% branch data
%	fbus	tbus	r	x	b	rateA	rateB	rateC	ratio	angle	status	angmin	angmax
mpc.branch = [
	1	2	0.002	0.04	0	150	0	0	0.95	0	1	-360	360;
	3	2	0.01	0.15	0	40	0	0	1.04	0	1	-360	360;
	2	4	0.005	0.08	0	0	0	0	1.02	0	1	-360	360;
	2	4	0.006	0.09	0.03	0	0	0	0.98	0	1	-360	360;
	2	5	0.003	0.1	0	60	0	0	0	12	1	-360	360;
	4	5	0.02	0.06	0.04	50	0	0	0	0	1	-360	360;
	1	6	0.01	0.2	0	25	0	0	0	-30	1	-360	360;
	7	2	0.008	0.12	0.02	40	0	0	0.97	30	1	-360	360;
	7	2	0.008	0.12	0	40	0	0	0.97	30	0	-360	360;
];
