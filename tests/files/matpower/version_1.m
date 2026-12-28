function [baseMVA, bus, gen, branch, areas, gencost] = version_1
%VERSION_1  The old format, without voltages in kV, with arithmetic and with comments in odd places.

%{
bus = [ this is not a table ];
%}
baseMVA = 100;
bus = [	% 5 buses
	1,	3,	0,	0,	0,	0,	1,	1,	0,	0,	1,	1.1,	0.9;
	2	2	21.7	12.7	0	0	1	1	0	0	1	1.1	0.9; 3	1	94.2	19	0	0	1	1	0	0	1	1.1	0.9

	4	1	95.6/2	-3.9	0	19	1	1	0	0	1	1.1 ...	the rest is in the next line
	0.9;
	5	1	7.6	16e-1	0	0	1	1	0	0	1	1.1	0.9;	];

gen = [
	1	232.4	-16.9	10	0	1.06	100	1	332.4	0;
	2	40	42.4	50	-40	1.045	100	1	140	0;
];
branch = [
	1	2	0.01938	0.05917	0.0528	0	0	0	0	0	1;
	1	5	0.05403	0.22304	0.0492	0	0	0	0	0	1;
	2	3	0.04699	0.19797	0.0438	0	0	0	0	0	1;
	2	4	0.05811	0.17632	0.034	0	0	0	0	0	1;
	3	4	0.06701	0.17103	0.0128	0	0	0	0	0	1;
	4	5	0.01335	0.04211	0	0	0	0	0.978	0	1;
];
areas = [ 1 1 ];
gencost = [ 2 0 0 3 0.0430293 20 0; 2 0 0 3 0.25 20 0 ];
return;
