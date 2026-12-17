-- ============================================================
-- Migration 115: Mark students who live outside Cork City
--
--   We only work inside the Cork City Council boundary (the red
--   line of the 2019 boundary extension). This migration lets the
--   CRM tell who lives inside it, from their Eircode or address:
--
--   1. public.service_area: the Cork City Council boundary as a
--      native polygon (Cork City Council open data, CC BY 4.0,
--      "Cork City Boundary", simplified to 5 m; 800 points).
--      point_in_service_area(lat, lng) tests a point against it.
--   2. Eircode helpers: extract_eircode() finds an Eircode (or a
--      routing key) in the Eircode field, or a full Eircode typed
--      into the address; area_from_routing_key() answers 'outside'
--      at once for a real routing key nowhere near the city (D08,
--      V94, P51...). The keys around the city (T12, T23, T34, T45,
--      T56, P14, P31, P32, P43) cross the boundary, so they need
--      the address located on a map.
--   3. students columns:
--        area_auto       'inside' | 'outside' | 'unknown', NULL = not checked yet
--        area_source     'eircode' | 'address' | 'routing_key'
--        area_lat/lng    the point the Eircode/address was found at
--        area_checked_at when area_auto was set; NULL = waiting for a check
--        area_override   'inside' | 'outside' set by hand (wins over area_auto)
--        area_approved   true = outside, but we take them anyway
--        area            generated: the one the app shows
--                        ('inside' | 'outside' | 'approved' | 'unknown' | NULL)
--   4. Trigger: when the Eircode or address changes, the automatic
--      answer is cleared (or set to 'outside' by the routing key),
--      so the Google Apps Script check picks the student up again.
--   5. Backfill: every student with a routing key far from the city
--      is marked 'outside' now; the rest wait for Apps Script.
--   6. Apps Script (service_role) RPCs: get_area_check_queue(),
--      record_student_area() / record_student_areas() (a batch, so
--      open pages reload once per batch, not once per student),
--      requeue_student_area_checks() (old answers stay shown until
--      the new ones arrive); sync_runs accepts 'checkStudentAreas'.
--   7. get_admin_students_page() returns area and filters by
--      p_area ('outside' | 'hide_outside' | 'unknown').
--
-- Safe to run more than once (idempotent).
-- Creates one table (public.service_area) with RLS on.
-- ============================================================

-- ------------------------------------------------------------
-- 1. The service area: Cork City Council boundary
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.service_area (
    id         SMALLINT    PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    name       TEXT        NOT NULL,
    boundary   POLYGON     NOT NULL,       -- (lng, lat) points
    source     TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.service_area ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can read the service area" ON public.service_area;
CREATE POLICY "Admins can read the service area"
    ON public.service_area
    FOR SELECT
    USING ((SELECT public.is_app_admin()));

REVOKE ALL ON public.service_area FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON public.service_area FROM authenticated;
GRANT SELECT ON public.service_area TO authenticated;

INSERT INTO public.service_area (id, name, source, boundary)
VALUES (
    1,
    'Cork City',
    'Cork City Council open data, "Cork City Boundary" (data.corkcity.ie, CC BY 4.0), simplified to 5 m',
    polygon
    '(
         (-8.384361,51.905328),(-8.384362,51.905275),(-8.384935,51.906261),(-8.385019,51.906667),(-8.384462,51.907323),(-8.383777,51.907805),
         (-8.383747,51.907914),(-8.381789,51.909287),(-8.381004,51.909981),(-8.380573,51.910554),(-8.380302,51.911122),(-8.380026,51.912434),
         (-8.380153,51.913700),(-8.381147,51.915878),(-8.381020,51.916063),(-8.381803,51.916941),(-8.382279,51.917684),(-8.382771,51.918683),
         (-8.382669,51.919210),(-8.383227,51.919279),(-8.383485,51.919880),(-8.383642,51.920770),(-8.383446,51.921753),(-8.382751,51.922816),
         (-8.381972,51.923491),(-8.377066,51.926143),(-8.376043,51.926846),(-8.375713,51.926934),(-8.374773,51.927830),(-8.374351,51.928559),
         (-8.374383,51.928734),(-8.373952,51.929901),(-8.373998,51.930269),(-8.373087,51.930346),(-8.373018,51.930440),(-8.373360,51.931095),
         (-8.374099,51.931857),(-8.374088,51.932129),(-8.373664,51.932407),(-8.374398,51.932318),(-8.375780,51.933706),(-8.376298,51.934015),
         (-8.377396,51.934484),(-8.382714,51.935867),(-8.383440,51.937036),(-8.384152,51.937519),(-8.384411,51.937561),(-8.384641,51.937904),
         (-8.386958,51.939995),(-8.387420,51.940206),(-8.387662,51.940099),(-8.390351,51.941570),(-8.391100,51.942095),(-8.391581,51.943442),
         (-8.392311,51.944715),(-8.392324,51.946078),(-8.390599,51.949383),(-8.390265,51.950607),(-8.390399,51.950664),(-8.390291,51.951369),
         (-8.389869,51.953151),(-8.389790,51.953140),(-8.389353,51.954002),(-8.388707,51.954891),(-8.387800,51.955110),(-8.387553,51.955236),
         (-8.387902,51.955622),(-8.387924,51.955965),(-8.386651,51.958002),(-8.386182,51.958961),(-8.385464,51.960644),(-8.385278,51.961917),
         (-8.385104,51.962155),(-8.384675,51.962344),(-8.385050,51.962406),(-8.385226,51.962606),(-8.385649,51.962724),(-8.387668,51.962635),
         (-8.388119,51.962689),(-8.388288,51.961304),(-8.388673,51.961299),(-8.388794,51.961682),(-8.389678,51.963110),(-8.391309,51.964657),
         (-8.392456,51.966138),(-8.393531,51.966932),(-8.394877,51.968297),(-8.395516,51.969388),(-8.396130,51.969751),(-8.397065,51.970068),
         (-8.397698,51.970050),(-8.397877,51.970141),(-8.398016,51.970115),(-8.399543,51.968706),(-8.401097,51.967591),(-8.403391,51.966131),
         (-8.405733,51.964807),(-8.405978,51.964536),(-8.407058,51.964111),(-8.408316,51.963743),(-8.409761,51.963623),(-8.414005,51.962954),
         (-8.414518,51.962707),(-8.415058,51.962313),(-8.415725,51.961752),(-8.415913,51.961469),(-8.417590,51.962129),(-8.417967,51.961922),
         (-8.418268,51.961395),(-8.420663,51.960206),(-8.420209,51.959545),(-8.420650,51.959433),(-8.420833,51.959414),(-8.421019,51.959749),
         (-8.421398,51.960113),(-8.422159,51.960300),(-8.422542,51.960309),(-8.422664,51.960251),(-8.423316,51.960330),(-8.424001,51.960011),
         (-8.424581,51.959856),(-8.426338,51.958886),(-8.426693,51.958849),(-8.427203,51.958388),(-8.427658,51.958116),(-8.428557,51.958971),
         (-8.430126,51.958175),(-8.434627,51.958228),(-8.434542,51.958130),(-8.434719,51.957938),(-8.435686,51.957235),(-8.436085,51.957046),
         (-8.437026,51.957005),(-8.437944,51.957148),(-8.438615,51.957060),(-8.440279,51.957008),(-8.441257,51.957106),(-8.442245,51.956954),
         (-8.442410,51.957099),(-8.443126,51.957176),(-8.443501,51.957300),(-8.444926,51.957196),(-8.447555,51.957344),(-8.449017,51.957286),
         (-8.449733,51.957250),(-8.451466,51.956666),(-8.453688,51.956180),(-8.453272,51.953711),(-8.457147,51.953198),(-8.458993,51.952742),
         (-8.459578,51.952767),(-8.460504,51.952473),(-8.463687,51.951750),(-8.463142,51.950879),(-8.462555,51.950242),(-8.461802,51.949161),
         (-8.462171,51.948997),(-8.462512,51.948540),(-8.462782,51.948403),(-8.464122,51.948107),(-8.466314,51.947755),(-8.466493,51.948483),
         (-8.468565,51.948526),(-8.472090,51.948476),(-8.474618,51.947683),(-8.475589,51.947153),(-8.475403,51.947018),(-8.476908,51.946018),
         (-8.478188,51.946289),(-8.478481,51.946256),(-8.478764,51.946384),(-8.480725,51.945960),(-8.482534,51.945269),(-8.482510,51.945027),
         (-8.483163,51.944882),(-8.485115,51.944215),(-8.485267,51.944209),(-8.485532,51.945920),(-8.489398,51.944746),(-8.488656,51.943516),
         (-8.490928,51.942886),(-8.492452,51.942148),(-8.494671,51.941331),(-8.494153,51.940736),(-8.493659,51.939070),(-8.494572,51.939114),
         (-8.495280,51.938907),(-8.495694,51.938699),(-8.495872,51.937816),(-8.495610,51.937796),(-8.495506,51.937679),(-8.495702,51.937600),
         (-8.495958,51.937314),(-8.496393,51.937288),(-8.498012,51.937419),(-8.499674,51.937679),(-8.499939,51.937587),(-8.501461,51.937460),
         (-8.502808,51.937088),(-8.503861,51.937034),(-8.504499,51.937098),(-8.506271,51.936893),(-8.507198,51.936682),(-8.507647,51.936497),
         (-8.508306,51.936009),(-8.509119,51.935202),(-8.512100,51.933811),(-8.512824,51.933639),(-8.514637,51.933461),(-8.515632,51.933994),
         (-8.516835,51.934372),(-8.519680,51.934647),(-8.520432,51.934655),(-8.520592,51.934581),(-8.521128,51.934810),(-8.524056,51.935369),
         (-8.525656,51.935413),(-8.527792,51.937202),(-8.529176,51.939254),(-8.529103,51.939305),(-8.529710,51.940418),(-8.531156,51.941933),
         (-8.531369,51.941954),(-8.533334,51.941322),(-8.536119,51.941450),(-8.537285,51.941604),(-8.540220,51.942544),(-8.541016,51.942964),
         (-8.541410,51.943403),(-8.542442,51.943809),(-8.543190,51.944261),(-8.547315,51.947386),(-8.548443,51.947998),(-8.549323,51.948722),
         (-8.551189,51.949883),(-8.554535,51.951291),(-8.556515,51.951880),(-8.561430,51.952652),(-8.561814,51.953592),(-8.562736,51.954269),
         (-8.562989,51.954207),(-8.563422,51.954270),(-8.564033,51.954219),(-8.564866,51.954312),(-8.565723,51.954172),(-8.566128,51.954319),
         (-8.568313,51.954614),(-8.569410,51.954891),(-8.570869,51.954782),(-8.571704,51.955927),(-8.572385,51.956448),(-8.572972,51.956514),
         (-8.573625,51.956427),(-8.573957,51.957301),(-8.574037,51.957838),(-8.574124,51.957872),(-8.574140,51.957345),(-8.574523,51.957091),
         (-8.575742,51.957369),(-8.576057,51.957361),(-8.576427,51.957240),(-8.576531,51.957065),(-8.576617,51.956790),(-8.576517,51.956571),
         (-8.576140,51.956127),(-8.575734,51.955917),(-8.575675,51.955796),(-8.575729,51.955696),(-8.576297,51.955443),(-8.576969,51.955366),
         (-8.577015,51.955310),(-8.576785,51.955050),(-8.576196,51.954818),(-8.575776,51.954216),(-8.575899,51.953947),(-8.576694,51.953195),
         (-8.577072,51.953026),(-8.576510,51.950864),(-8.578827,51.949245),(-8.578446,51.948946),(-8.581609,51.945144),(-8.583175,51.945708),
         (-8.583736,51.944763),(-8.584919,51.944973),(-8.585557,51.945221),(-8.586355,51.944685),(-8.586876,51.944679),(-8.587759,51.944324),
         (-8.588934,51.945196),(-8.589455,51.944936),(-8.590409,51.944203),(-8.591220,51.944930),(-8.592253,51.945470),(-8.592462,51.945167),
         (-8.594786,51.945112),(-8.596776,51.944835),(-8.597156,51.945602),(-8.598322,51.945045),(-8.598523,51.945182),(-8.598613,51.945125),
         (-8.599473,51.945566),(-8.600625,51.945984),(-8.603742,51.946405),(-8.603975,51.945099),(-8.604245,51.944581),(-8.605095,51.943382),
         (-8.605999,51.942571),(-8.606340,51.942027),(-8.606687,51.941693),(-8.607149,51.940847),(-8.607067,51.940706),(-8.607507,51.940437),
         (-8.610963,51.940464),(-8.612434,51.940983),(-8.612880,51.941017),(-8.614090,51.940878),(-8.614846,51.940875),(-8.615862,51.941105),
         (-8.616374,51.941412),(-8.616697,51.941492),(-8.617424,51.941383),(-8.618685,51.941346),(-8.619324,51.941637),(-8.620042,51.942538),
         (-8.622268,51.942508),(-8.623151,51.942661),(-8.624021,51.942986),(-8.625071,51.943254),(-8.626708,51.943476),(-8.628503,51.943539),
         (-8.629165,51.943974),(-8.629225,51.943867),(-8.629664,51.943721),(-8.630753,51.943040),(-8.631889,51.941499),(-8.631630,51.941027),
         (-8.630675,51.937140),(-8.631220,51.937277),(-8.632869,51.938057),(-8.633984,51.937052),(-8.632534,51.936391),(-8.633827,51.935289),
         (-8.634245,51.934613),(-8.632941,51.934187),(-8.634752,51.932994),(-8.637854,51.929927),(-8.636667,51.929342),(-8.636484,51.929181),
         (-8.634900,51.929317),(-8.633261,51.929147),(-8.633310,51.928545),(-8.633083,51.927443),(-8.633069,51.926302),(-8.631474,51.925345),
         (-8.629881,51.924073),(-8.629494,51.923637),(-8.629429,51.922413),(-8.629948,51.921753),(-8.629995,51.921530),(-8.629651,51.920548),
         (-8.629529,51.919497),(-8.629296,51.919462),(-8.629163,51.918563),(-8.629572,51.918525),(-8.631249,51.917942),(-8.631167,51.917696),
         (-8.631354,51.917063),(-8.631255,51.916479),(-8.632138,51.916457),(-8.632839,51.916358),(-8.632853,51.915665),(-8.634507,51.914068),
         (-8.634905,51.913419),(-8.635092,51.913062),(-8.635227,51.911967),(-8.632381,51.912070),(-8.632290,51.911914),(-8.632659,51.911852),
         (-8.632600,51.911745),(-8.629294,51.907108),(-8.629392,51.907089),(-8.628846,51.906323),(-8.629436,51.906216),(-8.627095,51.906165),
         (-8.627156,51.905833),(-8.628336,51.904422),(-8.627692,51.904183),(-8.628253,51.903521),(-8.629080,51.903460),(-8.628718,51.902710),
         (-8.628475,51.902728),(-8.628265,51.902349),(-8.629332,51.902179),(-8.630644,51.901570),(-8.631369,51.901540),(-8.631441,51.901631),
         (-8.632102,51.901382),(-8.632827,51.901300),(-8.633283,51.900983),(-8.634516,51.900503),(-8.634834,51.899840),(-8.635338,51.899819),
         (-8.635343,51.899588),(-8.636448,51.899271),(-8.637009,51.899013),(-8.636874,51.898902),(-8.636998,51.898381),(-8.637455,51.897972),
         (-8.637358,51.897769),(-8.637522,51.897659),(-8.635493,51.895636),(-8.634061,51.893398),(-8.634584,51.893248),(-8.634021,51.892492),
         (-8.633328,51.891188),(-8.632508,51.889050),(-8.632072,51.888692),(-8.631564,51.888431),(-8.631161,51.888355),(-8.630295,51.888364),
         (-8.630244,51.888119),(-8.632093,51.888019),(-8.632522,51.888118),(-8.633810,51.887881),(-8.634820,51.887371),(-8.635719,51.886515),
         (-8.635773,51.886151),(-8.634324,51.885243),(-8.633676,51.883863),(-8.636392,51.883013),(-8.635302,51.881486),(-8.634973,51.880401),
         (-8.636981,51.880192),(-8.636843,51.880041),(-8.636974,51.879560),(-8.636881,51.879207),(-8.636624,51.879011),(-8.636657,51.878411),
         (-8.636910,51.878252),(-8.636962,51.878022),(-8.636482,51.877845),(-8.636259,51.877933),(-8.635930,51.877899),(-8.635772,51.878146),
         (-8.634344,51.878369),(-8.633381,51.878406),(-8.628200,51.878274),(-8.628106,51.878353),(-8.628072,51.878269),(-8.623607,51.878086),
         (-8.617532,51.877230),(-8.616640,51.876877),(-8.616653,51.876814),(-8.616376,51.876684),(-8.616103,51.876719),(-8.615983,51.876661),
         (-8.615800,51.876740),(-8.614706,51.876675),(-8.613743,51.876471),(-8.609550,51.875391),(-8.606932,51.874566),(-8.601025,51.873313),
         (-8.597701,51.872856),(-8.596973,51.872790),(-8.596907,51.872851),(-8.596900,51.872784),(-8.595118,51.872631),(-8.592495,51.872505),
         (-8.589295,51.872474),(-8.588637,51.870977),(-8.587417,51.871181),(-8.586000,51.871243),(-8.582829,51.870711),(-8.580578,51.870757),
         (-8.579972,51.870481),(-8.579362,51.870335),(-8.578931,51.869513),(-8.578785,51.868899),(-8.578832,51.868622),(-8.578707,51.868580),
         (-8.577563,51.868648),(-8.577600,51.869008),(-8.577699,51.869037),(-8.576022,51.869195),(-8.575579,51.868414),(-8.575243,51.867469),
         (-8.574806,51.867699),(-8.574118,51.867865),(-8.573835,51.866762),(-8.572967,51.866768),(-8.571898,51.866912),(-8.571269,51.865909),
         (-8.569758,51.865711),(-8.568048,51.866049),(-8.567388,51.866067),(-8.567096,51.866376),(-8.566502,51.866176),(-8.566611,51.865905),
         (-8.566526,51.865836),(-8.565401,51.865702),(-8.564487,51.865434),(-8.564058,51.865443),(-8.563074,51.864787),(-8.563251,51.864350),
         (-8.562934,51.864067),(-8.562902,51.863842),(-8.563439,51.863520),(-8.563544,51.863373),(-8.562625,51.862992),(-8.562215,51.863338),
         (-8.561788,51.863470),(-8.561436,51.863340),(-8.560747,51.863387),(-8.560369,51.863197),(-8.559985,51.863175),(-8.559511,51.863323),
         (-8.559342,51.863460),(-8.555800,51.863867),(-8.555315,51.862852),(-8.554789,51.862645),(-8.555449,51.862231),(-8.553685,51.861632),
         (-8.553526,51.861663),(-8.553517,51.861796),(-8.551661,51.861937),(-8.549719,51.861832),(-8.549900,51.863126),(-8.546893,51.862387),
         (-8.547087,51.861892),(-8.547093,51.861528),(-8.545445,51.861491),(-8.542169,51.861126),(-8.542136,51.861294),(-8.541386,51.861830),
         (-8.541078,51.862177),(-8.539783,51.861854),(-8.532943,51.860492),(-8.531903,51.860379),(-8.530894,51.860399),(-8.529061,51.860714),
         (-8.528756,51.860568),(-8.528336,51.860121),(-8.528107,51.860023),(-8.527851,51.860017),(-8.527810,51.860500),(-8.527927,51.860499),
         (-8.527814,51.861294),(-8.527645,51.861409),(-8.526996,51.862623),(-8.526545,51.863098),(-8.525654,51.863783),(-8.524554,51.864529),
         (-8.524256,51.864530),(-8.523087,51.862934),(-8.523098,51.862643),(-8.522514,51.862251),(-8.522442,51.861966),(-8.521716,51.861341),
         (-8.520858,51.860956),(-8.518796,51.859014),(-8.516945,51.858879),(-8.514554,51.858379),(-8.514925,51.857648),(-8.515192,51.856551),
         (-8.515559,51.856017),(-8.515964,51.854569),(-8.515629,51.854520),(-8.514758,51.853342),(-8.513907,51.852441),(-8.513349,51.852089),
         (-8.512609,51.851784),(-8.512063,51.851263),(-8.511847,51.850870),(-8.511141,51.848677),(-8.510867,51.848214),(-8.510958,51.847523),
         (-8.510882,51.847186),(-8.510643,51.847138),(-8.510274,51.846744),(-8.508989,51.846116),(-8.507312,51.845635),(-8.506904,51.845318),
         (-8.506098,51.845084),(-8.506015,51.843722),(-8.505504,51.842142),(-8.503671,51.840639),(-8.498946,51.837162),(-8.496207,51.835535),
         (-8.495491,51.834615),(-8.495587,51.834039),(-8.495473,51.833682),(-8.495531,51.833279),(-8.495312,51.832700),(-8.493307,51.833525),
         (-8.491459,51.833923),(-8.491350,51.833805),(-8.489883,51.834077),(-8.489785,51.833710),(-8.489009,51.832389),(-8.489001,51.831267),
         (-8.488075,51.831183),(-8.487042,51.830677),(-8.484366,51.828795),(-8.481998,51.827310),(-8.481232,51.827675),(-8.480955,51.827457),
         (-8.478551,51.828658),(-8.476705,51.829401),(-8.473980,51.830705),(-8.474636,51.831700),(-8.473378,51.831992),(-8.472559,51.831059),
         (-8.471757,51.830682),(-8.471207,51.830519),(-8.470839,51.830234),(-8.470349,51.830707),(-8.469456,51.831287),(-8.468276,51.831781),
         (-8.467588,51.832004),(-8.466537,51.832186),(-8.466156,51.832335),(-8.466323,51.832534),(-8.464663,51.833036),(-8.464316,51.833215),
         (-8.464002,51.832970),(-8.461793,51.833840),(-8.462019,51.834045),(-8.461819,51.834454),(-8.461349,51.834767),(-8.460307,51.836023),
         (-8.460023,51.836117),(-8.459959,51.836267),(-8.460000,51.836535),(-8.460188,51.836693),(-8.459851,51.837534),(-8.459873,51.837739),
         (-8.460128,51.838063),(-8.460992,51.838577),(-8.460299,51.838723),(-8.458525,51.838821),(-8.458308,51.838975),(-8.458986,51.840092),
         (-8.457589,51.840541),(-8.455664,51.840915),(-8.455868,51.841314),(-8.455705,51.842202),(-8.455651,51.842341),(-8.455222,51.842443),
         (-8.451257,51.843248),(-8.449820,51.843272),(-8.448741,51.843458),(-8.447485,51.843797),(-8.445863,51.843503),(-8.443789,51.843578),
         (-8.443267,51.843697),(-8.442657,51.844069),(-8.441922,51.844108),(-8.441568,51.844036),(-8.440774,51.843669),(-8.440263,51.843572),
         (-8.439826,51.843601),(-8.439708,51.843682),(-8.438064,51.843626),(-8.437305,51.843673),(-8.433868,51.843452),(-8.433741,51.843315),
         (-8.431270,51.842106),(-8.431016,51.841770),(-8.430215,51.842711),(-8.428648,51.843510),(-8.428371,51.844030),(-8.428157,51.844165),
         (-8.427327,51.845293),(-8.427046,51.845540),(-8.426976,51.845965),(-8.426582,51.846684),(-8.426527,51.847637),(-8.423414,51.848427),
         (-8.421934,51.848921),(-8.420538,51.849226),(-8.418411,51.849543),(-8.416682,51.850209),(-8.415519,51.850452),(-8.412595,51.849014),
         (-8.411881,51.848745),(-8.411254,51.848622),(-8.406450,51.846494),(-8.404933,51.845553),(-8.404689,51.845303),(-8.403767,51.844973),
         (-8.402306,51.844805),(-8.401426,51.844526),(-8.399195,51.843575),(-8.397757,51.842644),(-8.397114,51.842682),(-8.397057,51.842301),
         (-8.396811,51.842737),(-8.396609,51.842573),(-8.395711,51.843061),(-8.394730,51.844162),(-8.394717,51.844492),(-8.394579,51.844737),
         (-8.394815,51.844961),(-8.395159,51.845092),(-8.395669,51.846377),(-8.395567,51.847094),(-8.395381,51.847314),(-8.395072,51.847463),
         (-8.395025,51.847777),(-8.393899,51.847786),(-8.391175,51.848063),(-8.391445,51.848437),(-8.389554,51.848846),(-8.389122,51.847725),
         (-8.387914,51.848044),(-8.388080,51.848645),(-8.385763,51.848857),(-8.384893,51.848792),(-8.383810,51.848392),(-8.383545,51.848367),
         (-8.383008,51.848084),(-8.381870,51.847914),(-8.381444,51.847728),(-8.381250,51.848234),(-8.380153,51.848144),(-8.379808,51.848273),
         (-8.379106,51.848063),(-8.376489,51.849724),(-8.375470,51.849264),(-8.374982,51.848739),(-8.372733,51.849375),(-8.371452,51.850168),
         (-8.370257,51.850718),(-8.369833,51.850817),(-8.369895,51.851419),(-8.370052,51.851622),(-8.369609,51.851746),(-8.370382,51.852628),
         (-8.368454,51.853546),(-8.366525,51.853747),(-8.365220,51.853585),(-8.364225,51.853572),(-8.363215,51.853696),(-8.363301,51.854526),
         (-8.363511,51.854821),(-8.363537,51.855090),(-8.364192,51.856615),(-8.363293,51.856912),(-8.362676,51.857411),(-8.362282,51.858060),
         (-8.361214,51.859389),(-8.359997,51.861504),(-8.359634,51.861884),(-8.358422,51.862704),(-8.357408,51.863246),(-8.357552,51.863355),
         (-8.355130,51.865154),(-8.355839,51.865415),(-8.357045,51.866405),(-8.356463,51.866536),(-8.356505,51.866905),(-8.356806,51.866927),
         (-8.356971,51.867376),(-8.357817,51.868495),(-8.358055,51.870013),(-8.358077,51.870396),(-8.357030,51.870618),(-8.357394,51.871150),
         (-8.358253,51.872314),(-8.358720,51.872736),(-8.359511,51.873159),(-8.360988,51.873661),(-8.360178,51.874989),(-8.360208,51.876502),
         (-8.359718,51.876801),(-8.359859,51.876906),(-8.359207,51.877671),(-8.358683,51.877577),(-8.358106,51.878562),(-8.358081,51.878844),
         (-8.357509,51.879947),(-8.386370,51.882170),(-8.386984,51.892178),(-8.390808,51.898115),(-8.389320,51.901667),(-8.388106,51.902412),
         (-8.387019,51.901976),(-8.387208,51.901678),(-8.387216,51.901440),(-8.385934,51.901420),(-8.383328,51.902016),(-8.383163,51.902234),
         (-8.380600,51.902286),(-8.380619,51.903355),(-8.381130,51.903377),(-8.382488,51.904019),(-8.384064,51.904230),(-8.384025,51.905029),
         (-8.384269,51.905137),(-8.384254,51.905287)
        )'
)
ON CONFLICT (id) DO UPDATE
SET name       = EXCLUDED.name,
    source     = EXCLUDED.source,
    boundary   = EXCLUDED.boundary,
    updated_at = now()
WHERE public.service_area.boundary::TEXT IS DISTINCT FROM EXCLUDED.boundary::TEXT;

-- Is this point (WGS84 latitude, longitude) inside the service area?
-- NULL when there is no point or no boundary.
CREATE OR REPLACE FUNCTION public.point_in_service_area(p_lat DOUBLE PRECISION, p_lng DOUBLE PRECISION)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT CASE
        WHEN p_lat IS NULL OR p_lng IS NULL THEN NULL
        ELSE (SELECT sa.boundary @> point(p_lng, p_lat) FROM public.service_area sa WHERE sa.id = 1)
    END;
$$;

REVOKE EXECUTE ON FUNCTION public.point_in_service_area(DOUBLE PRECISION, DOUBLE PRECISION) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.point_in_service_area(DOUBLE PRECISION, DOUBLE PRECISION) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 2. Eircode helpers
-- ------------------------------------------------------------

-- Every Eircode routing key in use (139)
CREATE OR REPLACE FUNCTION public.eircode_routing_keys()
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
    SELECT ARRAY[
        'A41','A42','A45','A63','A67','A75','A81','A82','A83','A84','A85','A86','A91','A92','A94','A96','A98',
        'C15',
        'D01','D02','D03','D04','D05','D06','D6W','D07','D08','D09','D10','D11','D12','D13','D14','D15','D16','D17','D18','D20','D22','D24',
        'E21','E25','E32','E34','E41','E45','E53','E91',
        'F12','F23','F26','F28','F31','F35','F42','F45','F52','F56','F91','F92','F93','F94',
        'H12','H14','H16','H18','H23','H53','H54','H62','H65','H71','H91',
        'K32','K34','K36','K45','K56','K67','K78',
        'N37','N39','N41','N91',
        'P12','P14','P17','P24','P25','P31','P32','P36','P43','P47','P51','P56','P61','P67','P72','P75','P81','P85',
        'R14','R21','R32','R35','R42','R45','R51','R56','R93','R95',
        'T12','T23','T34','T45','T56',
        'V14','V15','V23','V31','V35','V42','V92','V93','V94','V95',
        'W12','W23','W34','W91',
        'X35','X42','X91',
        'Y14','Y21','Y25','Y34','Y35'
    ]::TEXT[];
$$;

-- Routing keys whose area touches or comes close to the Cork City boundary:
-- someone with one of these may live on either side, so only the map can tell.
CREATE OR REPLACE FUNCTION public.service_area_routing_keys()
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
    SELECT ARRAY['T12','T23','T34','T45','T56','P14','P31','P32','P43']::TEXT[];
$$;

-- The Eircode of a student, without spaces (e.g. 'T12AB34'), or just its routing
-- key (e.g. 'D08') when the rest is missing or mistyped, or NULL. Looks in the
-- Eircode field first, then for a full Eircode typed into the address.
CREATE OR REPLACE FUNCTION public.extract_eircode(p_eircode TEXT, p_address TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
DECLARE
    v_text    TEXT := upper(COALESCE(p_eircode, ''));
    v_compact TEXT := regexp_replace(v_text, '[^A-Z0-9]', '', 'g');
    v_key     TEXT;
    v_match   TEXT[];
    -- A full Eircode inside other text: routing key, optional space or dash, 4 characters.
    -- The 4 characters are not held to the Eircode alphabet: an O typed for a 0 still
    -- reaches the map lookup, which decides whether the code is real.
    c_full_in_text CONSTANT TEXT :=
        '(?:^|[^A-Z0-9])([AC-FHKNPRTV-Y][0-9]{2}|D6W)[ -]?([A-Z0-9]{4})(?:[^A-Z0-9]|$)';
BEGIN
    -- 1. The Eircode field holds just an Eircode (any spacing): 'T12 AB34', 't12ab34', 'T12-AB34'
    IF v_compact ~ '^([AC-FHKNPRTV-Y][0-9]{2}|D6W)[A-Z0-9]{4}$'
       AND left(v_compact, 3) = ANY (public.eircode_routing_keys()) THEN
        RETURN v_compact;
    END IF;

    -- 2. A full Eircode somewhere in the Eircode field: 'Cork T12 AB34'
    v_match := regexp_match(v_text, c_full_in_text);
    IF v_match IS NOT NULL AND v_match[1] = ANY (public.eircode_routing_keys()) THEN
        RETURN v_match[1] || v_match[2];
    END IF;

    -- 3. A full Eircode typed into the address
    v_match := regexp_match(upper(COALESCE(p_address, '')), c_full_in_text);
    IF v_match IS NOT NULL AND v_match[1] = ANY (public.eircode_routing_keys()) THEN
        RETURN v_match[1] || v_match[2];
    END IF;

    -- 4. Only the routing key is usable: 'T12', or 'D08 XY1' with a character missing
    v_key := left(v_compact, 3);
    IF length(v_compact) BETWEEN 3 AND 8 AND v_key = ANY (public.eircode_routing_keys()) THEN
        RETURN v_key;
    END IF;

    RETURN NULL;
END;
$$;

-- 'outside' when the student's routing key is real and nowhere near the city; else NULL
CREATE OR REPLACE FUNCTION public.area_from_routing_key(p_eircode TEXT, p_address TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
    SELECT CASE
        WHEN k.key IS NULL THEN NULL
        WHEN k.key = ANY (public.service_area_routing_keys()) THEN NULL
        ELSE 'outside'
    END
    FROM (SELECT left(public.extract_eircode(p_eircode, p_address), 3) AS key) k;
$$;

-- What the area check looked at: a change in spacing or case is not a change
CREATE OR REPLACE FUNCTION public.area_input_key(p_eircode TEXT, p_address TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
    SELECT regexp_replace(upper(COALESCE(p_eircode, '')), '[^A-Z0-9]', '', 'g')
        || '|'
        || lower(regexp_replace(btrim(COALESCE(p_address, '')), '\s+', ' ', 'g'));
$$;

REVOKE EXECUTE ON FUNCTION public.eircode_routing_keys() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.service_area_routing_keys() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.extract_eircode(TEXT, TEXT) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.area_from_routing_key(TEXT, TEXT) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.area_input_key(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.eircode_routing_keys() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.service_area_routing_keys() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.extract_eircode(TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.area_from_routing_key(TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.area_input_key(TEXT, TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 3. students columns
-- ------------------------------------------------------------
ALTER TABLE public.students
    ADD COLUMN IF NOT EXISTS area_auto       TEXT,
    ADD COLUMN IF NOT EXISTS area_source     TEXT,
    ADD COLUMN IF NOT EXISTS area_lat        DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS area_lng        DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS area_checked_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS area_override   TEXT,
    ADD COLUMN IF NOT EXISTS area_approved   BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'students_area_auto_valid' AND conrelid = 'public.students'::regclass) THEN
        ALTER TABLE public.students
            ADD CONSTRAINT students_area_auto_valid
            CHECK (area_auto IS NULL OR area_auto IN ('inside', 'outside', 'unknown'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'students_area_source_valid' AND conrelid = 'public.students'::regclass) THEN
        ALTER TABLE public.students
            ADD CONSTRAINT students_area_source_valid
            CHECK (area_source IS NULL OR area_source IN ('eircode', 'address', 'routing_key'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'students_area_override_valid' AND conrelid = 'public.students'::regclass) THEN
        ALTER TABLE public.students
            ADD CONSTRAINT students_area_override_valid
            CHECK (area_override IS NULL OR area_override IN ('inside', 'outside'));
    END IF;
END $$;

-- What the app shows: a hand-set answer wins over the automatic one, and an
-- approved outsider is 'approved' (grey) rather than 'outside' (red).
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'public.students'::regclass AND attname = 'area' AND NOT attisdropped
    ) THEN
        ALTER TABLE public.students
            ADD COLUMN area TEXT GENERATED ALWAYS AS (
                CASE
                    WHEN COALESCE(area_override, area_auto) = 'outside' AND area_approved THEN 'approved'
                    ELSE COALESCE(area_override, area_auto)
                END
            ) STORED;
    END IF;
END $$;

-- The Apps Script queue (students waiting for a check) and the area filters
CREATE INDEX IF NOT EXISTS idx_students_area_queue
    ON public.students (created_at DESC, id)
    WHERE area_checked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_students_area
    ON public.students (area)
    WHERE area IS NOT NULL AND area <> 'inside';

-- ------------------------------------------------------------
-- 4. Trigger: a new Eircode or address means a new check
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_students_area_fn()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'UPDATE'
       AND public.area_input_key(NEW.eircode, NEW.address) = public.area_input_key(OLD.eircode, OLD.address) THEN
        RETURN NEW;
    END IF;

    NEW.area_lat := NULL;
    NEW.area_lng := NULL;
    IF public.area_from_routing_key(NEW.eircode, NEW.address) = 'outside' THEN
        NEW.area_auto       := 'outside';
        NEW.area_source     := 'routing_key';
        NEW.area_checked_at := now();
    ELSE
        -- Not checked yet: Google Apps Script locates the Eircode/address within minutes
        NEW.area_auto       := NULL;
        NEW.area_source     := NULL;
        NEW.area_checked_at := NULL;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_students_area ON public.students;
CREATE TRIGGER trg_students_area
    BEFORE INSERT OR UPDATE OF eircode, address ON public.students
    FOR EACH ROW EXECUTE FUNCTION public.trg_students_area_fn();

-- ------------------------------------------------------------
-- 5. Backfill: routing keys far from the city are 'outside' now
-- ------------------------------------------------------------
UPDATE public.students
SET area_auto       = 'outside',
    area_source     = 'routing_key',
    area_lat        = NULL,
    area_lng        = NULL,
    area_checked_at = now()
WHERE area_auto IS NULL
  AND public.area_from_routing_key(eircode, address) = 'outside';

-- ------------------------------------------------------------
-- 6. Google Apps Script (service_role) RPCs
-- ------------------------------------------------------------

-- Students waiting for a check (never checked, changed since, or queued again),
-- newest first, with the Eircode found for them
CREATE OR REPLACE FUNCTION public.get_area_check_queue(p_limit INT DEFAULT 100)
RETURNS TABLE (
    id         UUID,
    eircode    TEXT,
    address    TEXT,
    eircode_found TEXT,
    pending_total BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT s.id,
           s.eircode,
           s.address,
           CASE WHEN length(public.extract_eircode(s.eircode, s.address)) = 7
                THEN public.extract_eircode(s.eircode, s.address) END AS eircode_found,
           COUNT(*) OVER () AS pending_total
    FROM public.students s
    WHERE s.area_checked_at IS NULL
    ORDER BY s.created_at DESC NULLS LAST, s.id
    LIMIT LEAST(1000, GREATEST(1, COALESCE(p_limit, 100)));
$$;

-- Stores where a student's Eircode/address was found (or that it wasn't: NULL point).
-- p_eircode / p_address are the values the script looked at: if the student was edited
-- in the meantime, nothing is stored (the new values are already waiting in the queue).
-- Returns the stored area_auto, or 'stale' when nothing was stored.
CREATE OR REPLACE FUNCTION public.record_student_area(
    p_student_id UUID,
    p_eircode    TEXT,
    p_address    TEXT,
    p_lat        DOUBLE PRECISION,
    p_lng        DOUBLE PRECISION,
    p_source     TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_has_point BOOLEAN := p_lat IS NOT NULL AND p_lng IS NOT NULL
                           AND p_lat BETWEEN -90 AND 90 AND p_lng BETWEEN -180 AND 180;
    v_inside    BOOLEAN;
    v_area      TEXT;
BEGIN
    IF v_has_point THEN
        v_inside := public.point_in_service_area(p_lat, p_lng);
        v_area := CASE WHEN v_inside IS NULL THEN 'unknown' WHEN v_inside THEN 'inside' ELSE 'outside' END;
    ELSE
        v_area := 'unknown';
    END IF;

    UPDATE public.students s
    SET area_auto       = v_area,
        area_source     = CASE WHEN v_has_point AND p_source IN ('eircode', 'address') THEN p_source END,
        area_lat        = CASE WHEN v_has_point THEN p_lat END,
        area_lng        = CASE WHEN v_has_point THEN p_lng END,
        area_checked_at = now()
    WHERE s.id = p_student_id
      AND public.area_input_key(s.eircode, s.address) = public.area_input_key(p_eircode, p_address);

    IF NOT FOUND THEN
        RETURN 'stale';
    END IF;
    RETURN v_area;
END;
$$;

-- A batch of answers from one Apps Script run, stored together: open pages then
-- reload once for the batch rather than once per student. p_results is a JSON
-- array of {student_id, eircode, address, lat, lng, source}; returns what
-- record_student_area() returned for each, in the same order.
CREATE OR REPLACE FUNCTION public.record_student_areas(p_results JSONB)
RETURNS TEXT[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_item JSONB;
    v_out  TEXT[] := ARRAY[]::TEXT[];
BEGIN
    IF jsonb_typeof(p_results) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'p_results must be a JSON array';
    END IF;
    IF jsonb_array_length(p_results) > 200 THEN
        RAISE EXCEPTION 'At most 200 answers at a time';
    END IF;

    FOR v_item IN
        SELECT e.value FROM jsonb_array_elements(p_results) WITH ORDINALITY AS e(value, ord) ORDER BY e.ord
    LOOP
        v_out := v_out || public.record_student_area(
            (v_item->>'student_id')::UUID,
            v_item->>'eircode',
            v_item->>'address',
            (v_item->>'lat')::DOUBLE PRECISION,
            (v_item->>'lng')::DOUBLE PRECISION,
            v_item->>'source'
        );
    END LOOP;
    RETURN v_out;
END;
$$;

-- Puts every student checked by Google back in the queue (e.g. after the boundary
-- or the rules change). Their current answers stay shown until the new ones arrive;
-- routing-key answers stay as they are. Returns how many were queued.
CREATE OR REPLACE FUNCTION public.requeue_student_area_checks()
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_count INT;
BEGIN
    UPDATE public.students
    SET area_checked_at = NULL
    WHERE area_checked_at IS NOT NULL
      AND area_source IS DISTINCT FROM 'routing_key';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.get_area_check_queue(INT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_student_area(UUID, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_student_areas(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.requeue_student_area_checks() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_area_check_queue(INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_student_area(UUID, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_student_areas(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.requeue_student_area_checks() TO service_role;

-- The area check logs its runs next to the form sync (Settings → Data & Hygiene → Sync Health)
ALTER TABLE public.sync_runs DROP CONSTRAINT IF EXISTS sync_runs_job_name_check;
ALTER TABLE public.sync_runs
    ADD CONSTRAINT sync_runs_job_name_check CHECK (job_name IN (
        'onFormSubmit',
        'syncAllRecent',
        'syncFromSupabase',
        'syncMissingPhoneNumbers',
        'syncAllRowsBatched',
        'healthCheck',
        'checkStudentAreas'
    ));

-- ------------------------------------------------------------
-- 7. get_admin_students_page(): returns area, filters by p_area
--    (migration 112 plus area; everything else unchanged)
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN, TEXT);
DROP FUNCTION IF EXISTS public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.get_admin_students_page(
    p_search        TEXT    DEFAULT '',
    p_course_id     UUID    DEFAULT NULL,
    p_status        TEXT    DEFAULT NULL,
    p_no_courses    BOOLEAN DEFAULT FALSE,
    p_sort_key      TEXT    DEFAULT 'created_at',
    p_sort_dir      TEXT    DEFAULT 'desc',
    p_limit         INT     DEFAULT 30,
    p_offset        INT     DEFAULT 0,
    p_missing_field TEXT    DEFAULT NULL,
    p_has_flags     BOOLEAN DEFAULT NULL,
    p_iris_status   TEXT    DEFAULT NULL,
    p_area          TEXT    DEFAULT NULL
)
RETURNS TABLE (
    id          UUID,
    first_name  TEXT,
    last_name   TEXT,
    email       TEXT,
    phone       TEXT,
    address     TEXT,
    eircode     TEXT,
    dob         DATE,
    iris_id     TEXT,
    iris_url    TEXT,
    area        TEXT,
    created_at  TIMESTAMPTZ,
    total_count BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clean_search  TEXT    := NULLIF(btrim(COALESCE(p_search, '')), '');
    v_status        TEXT    := NULLIF(NULLIF(lower(btrim(COALESCE(p_status, ''))), ''), 'all');
    v_no_courses    BOOLEAN := COALESCE(p_no_courses, FALSE);
    v_sort_key      TEXT    := lower(btrim(COALESCE(p_sort_key, 'created_at')));
    v_sort_dir      TEXT    := CASE WHEN lower(btrim(COALESCE(p_sort_dir, 'desc'))) = 'asc' THEN 'ASC' ELSE 'DESC' END;
    v_limit         INT     := LEAST(500, GREATEST(1, COALESCE(p_limit, 30)));
    v_offset        INT     := GREATEST(0, COALESCE(p_offset, 0));
    v_missing_field TEXT    := NULLIF(lower(btrim(COALESCE(p_missing_field, ''))), '');
    v_iris_status   TEXT    := NULLIF(lower(btrim(COALESCE(p_iris_status, ''))), '');
    v_area          TEXT    := NULLIF(lower(btrim(COALESCE(p_area, ''))), '');
    v_where_parts   TEXT[]  := ARRAY['TRUE'];
    v_where_sql     TEXT;
    v_order_sql     TEXT;
    v_total_count   BIGINT  := NULL;
    v_raw_term      TEXT;
    v_esc_term      TEXT;
    v_esc_eircode   TEXT;
    v_digits        TEXT;
    v_term_cond     TEXT;
    v_sql           TEXT;
BEGIN
    IF NOT public.is_app_admin() THEN
        RAISE EXCEPTION 'Only admins can list students' USING ERRCODE = '42501';
    END IF;

    -- Build indexable trigram predicates directly on students.search_text / phone_digits
    IF v_clean_search IS NOT NULL THEN
        FOR v_raw_term IN
            SELECT btrim(t)
            FROM regexp_split_to_table(v_clean_search, '\s+') AS t
            WHERE length(btrim(t)) > 0
        LOOP
            v_esc_term := replace(replace(replace(lower(v_raw_term), '\', '\\'), '%', '\%'), '_', '\_');
            v_esc_eircode := replace(replace(replace(lower(replace(v_raw_term, ' ', '')), '\', '\\'), '%', '\%'), '_', '\_');
            v_digits := regexp_replace(v_raw_term, '\D', '', 'g');

            v_term_cond := format('s.search_text LIKE %L ESCAPE ''\''', '%' || v_esc_term || '%');

            IF v_esc_eircode <> v_esc_term THEN
                v_term_cond := v_term_cond || format(' OR s.search_text LIKE %L ESCAPE ''\''', '%' || v_esc_eircode || '%');
            END IF;

            IF v_raw_term ~ '^[0-9+().-]+$' AND length(v_digits) >= 3 THEN
                v_term_cond := v_term_cond || format(' OR s.phone_digits LIKE %L', '%' || v_digits || '%');
                IF v_digits LIKE '0%' AND length(v_digits) >= 4 THEN
                    v_term_cond := v_term_cond || format(' OR s.phone_digits LIKE %L', '%' || substr(v_digits, 2) || '%');
                END IF;
            END IF;

            v_where_parts := array_append(v_where_parts, '(' || v_term_cond || ')');
        END LOOP;
    END IF;

    IF v_no_courses THEN
        v_where_parts := array_append(
            v_where_parts,
            'NOT EXISTS (SELECT 1 FROM public.enrollments e WHERE e.student_id = s.id)'
        );
    ELSIF p_course_id IS NOT NULL AND v_status IS NOT NULL THEN
        v_where_parts := array_append(
            v_where_parts,
            'EXISTS (SELECT 1 FROM public.enrollments e WHERE e.student_id = s.id AND e.course_id = $1 AND e.status = $2)'
        );
    ELSIF p_course_id IS NOT NULL THEN
        v_where_parts := array_append(
            v_where_parts,
            'EXISTS (SELECT 1 FROM public.enrollments e WHERE e.student_id = s.id AND e.course_id = $1)'
        );
    ELSIF v_status IS NOT NULL THEN
        v_where_parts := array_append(
            v_where_parts,
            'EXISTS (SELECT 1 FROM public.enrollments e WHERE e.student_id = s.id AND e.status = $2)'
        );
    END IF;

    IF v_missing_field = 'email' THEN
        v_where_parts := array_append(v_where_parts, 'NULLIF(btrim(COALESCE(s.email, '''')), '''') IS NULL');
    ELSIF v_missing_field = 'phone' THEN
        v_where_parts := array_append(v_where_parts, 'NULLIF(btrim(COALESCE(s.phone, '''')), '''') IS NULL');
    ELSIF v_missing_field = 'eircode' THEN
        v_where_parts := array_append(v_where_parts, 'NULLIF(btrim(COALESCE(s.eircode, '''')), '''') IS NULL');
    ELSIF v_missing_field = 'dob' THEN
        v_where_parts := array_append(v_where_parts, 's.dob IS NULL');
    ELSIF v_missing_field = 'iris_id' THEN
        v_where_parts := array_append(v_where_parts, 'NULLIF(btrim(COALESCE(s.iris_id, '''')), '''') IS NULL');
    END IF;

    IF p_has_flags IS TRUE THEN
        v_where_parts := array_append(v_where_parts, 'EXISTS (SELECT 1 FROM public.student_flags sf WHERE sf.student_id = s.id)');
    ELSIF p_has_flags IS FALSE THEN
        v_where_parts := array_append(v_where_parts, 'NOT EXISTS (SELECT 1 FROM public.student_flags sf WHERE sf.student_id = s.id)');
    END IF;

    IF v_iris_status = 'in_iris' THEN
        v_where_parts := array_append(v_where_parts, 'NULLIF(btrim(COALESCE(s.iris_id, '''')), '''') IS NOT NULL');
    ELSIF v_iris_status = 'not_in_iris' THEN
        v_where_parts := array_append(v_where_parts, 'NULLIF(btrim(COALESCE(s.iris_id, '''')), '''') IS NULL');
    END IF;

    -- Service area (migration 115): 'outside' = red only; 'hide_outside' = everyone but them
    IF v_area = 'outside' THEN
        v_where_parts := array_append(v_where_parts, 's.area = ''outside''');
    ELSIF v_area = 'hide_outside' THEN
        v_where_parts := array_append(v_where_parts, 's.area IS DISTINCT FROM ''outside''');
    ELSIF v_area = 'unknown' THEN
        v_where_parts := array_append(v_where_parts, 's.area = ''unknown''');
    END IF;

    v_where_sql := array_to_string(v_where_parts, ' AND ');

    -- Compute total_count once on page 0 (avoids full-result window buffering on subsequent infinite-scroll pages)
    IF v_offset = 0 THEN
        EXECUTE format('SELECT COUNT(*)::BIGINT FROM public.students s WHERE %s', v_where_sql)
            INTO v_total_count
            USING p_course_id, v_status;
    END IF;

    -- Direct ORDER BY unlocks B-tree streaming (idx_students_created_at_id) for the default sort
    IF v_sort_key = 'courses' THEN
        v_sql := format($q$
            WITH filtered AS (
                SELECT s.id, s.first_name, s.last_name, s.email, s.phone, s.address, s.eircode, s.dob, s.iris_id, s.iris_url, s.area, s.created_at
                FROM public.students s
                WHERE %s
            ),
            enrollment_counts AS (
                SELECT e.student_id, COUNT(*)::INT AS course_count
                FROM public.enrollments e
                WHERE e.student_id IN (SELECT f.id FROM filtered f)
                GROUP BY e.student_id
            )
            SELECT
                f.id, f.first_name, f.last_name, f.email, f.phone, f.address, f.eircode, f.dob, f.iris_id, f.iris_url, f.area, f.created_at,
                $3::BIGINT AS total_count
            FROM filtered f
            LEFT JOIN enrollment_counts ec ON ec.student_id = f.id
            ORDER BY COALESCE(ec.course_count, 0) %s NULLS LAST, f.created_at DESC NULLS LAST, f.id ASC
            LIMIT $4 OFFSET $5
        $q$, v_where_sql, v_sort_dir);
    ELSE
        IF v_sort_key = 'name' THEN
            v_order_sql := format(
                'lower(btrim(COALESCE(s.first_name, '''') || '' '' || COALESCE(s.last_name, ''''))) %s NULLS LAST, s.created_at DESC NULLS LAST, s.id ASC',
                v_sort_dir
            );
        ELSIF v_sort_key = 'phone' THEN
            v_order_sql := format(
                '(NULLIF(btrim(s.phone), '''') IS NULL) ASC, lower(NULLIF(btrim(s.phone), '''')) %s NULLS LAST, s.created_at DESC NULLS LAST, s.id ASC',
                v_sort_dir
            );
        ELSIF v_sort_key = 'eircode' THEN
            v_order_sql := format(
                '(NULLIF(btrim(s.eircode), '''') IS NULL) ASC, lower(NULLIF(btrim(s.eircode), '''')) %s NULLS LAST, s.created_at DESC NULLS LAST, s.id ASC',
                v_sort_dir
            );
        ELSIF v_sort_key = 'iris_id' THEN
            v_order_sql := format(
                '(NULLIF(btrim(s.iris_id), '''') IS NULL) ASC, lower(NULLIF(btrim(s.iris_id), '''')) %s NULLS LAST, s.created_at DESC NULLS LAST, s.id ASC',
                v_sort_dir
            );
        ELSIF v_sort_dir = 'ASC' THEN
            v_order_sql := 's.created_at ASC NULLS LAST, s.id ASC';
        ELSE
            v_order_sql := 's.created_at DESC NULLS LAST, s.id ASC';
        END IF;

        v_sql := format($q$
            SELECT
                s.id, s.first_name, s.last_name, s.email, s.phone, s.address, s.eircode, s.dob, s.iris_id, s.iris_url, s.area, s.created_at,
                $3::BIGINT AS total_count
            FROM public.students s
            WHERE %s
            ORDER BY %s
            LIMIT $4 OFFSET $5
        $q$, v_where_sql, v_order_sql);
    END IF;

    RETURN QUERY EXECUTE v_sql USING p_course_id, v_status, v_total_count, v_limit, v_offset;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN, TEXT, TEXT)
    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN, TEXT, TEXT)
    TO authenticated;
