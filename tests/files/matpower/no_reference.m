function mpc = no_reference
%NO_REFERENCE  The generator at the reference bus is off, so the first bus with a fixed voltage takes over.
mpc.version = '2';
mpc.baseMVA = 100;
mpc.bus = [
	1	3	10	3	0	0	1	1	0	135	1	1.1	0.9;
	2	1	20	6	0	0	1	1	0	135	1	1.1	0.9;
	3	2	15	5	0	0	1	1	4	135	1	1.1	0.9;
	4	2	15	5	0	0	1	1	0	135	1	1.1	0.9;
];
mpc.gen = [
	4	25	0	40	-40	1.02	100	1	100	0;
	1	30	0	40	-40	1.05	100	0	100	0;
	3	10	0	40	-40	1.01	100	1	100	0;
];
mpc.branch = [
	1	2	0.02	0.06	0.03	130	0	0	0	0	1	-360	360;
	2	3	0.05	0.19	0.02	130	0	0	0	0	1	-360	360;
	3	4	0.06	0.17	0.02	65	0	0	0	0	1	-360	360;
	4	1	0.01	0.04	0	130	0	0	0	0	1	-360	360;
];
