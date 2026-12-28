function mpc = changes
%CHANGES  Code that people add to a grid of their own.
define_constants;
mpc.version = '2';
mpc.baseMVA = 1;
mpc.bus = [
	1	3	0	0	0	0	1	1	0	20	1	1.1	0.9;
	2	1	400	120	0	0	1	1	0	20	1	1.1	0.9;
	3	1	250	80	0	0	1	1	0	20	1	1.1	0.9;
	4	1	300	90	0	0	1	1	0	20	1	1.1	0.9;
];
mpc.gen = [
	1	0	0	10	-10	1	100	1	10	0;
];
mpc.branch = [
	1	2	0.002	0.0015	0	5	0	0	0	0	1	-360	360;
	2	3	0.004	0.0030	0	5	0	0	0	0	1	-360	360;
	3	4	0.003	0.0022	0	5	0	0	0	0	1	-360	360;
	4	1	0.005	0.0040	0	5	0	0	0	0	1	-360	360;
];
mpc.bus(:, 3:4) = mpc.bus(:, 3:4) / 1000;	% from kW to MW
mpc.bus(3, PD) = 1.5 * mpc.bus(3, PD) + 0.1;	% a new workshop
mpc.gen(1, VG) = 1.02;
mpc.branch(3, BR_STATUS) = 0;	% open the ring
mpc.branch(:, [BR_R, BR_X]) = -2 * -mpc.branch(:, [BR_R, BR_X]) / 2;
