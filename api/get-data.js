// api/get-data.js
// Public NEIS data proxy. Only known endpoints and parameters are forwarded.
const ALLOWED_ENDPOINTS = new Set([
  'schoolInfo',
  'elsTimetable',
  'misTimetable',
  'hisTimetable',
  'mealServiceDietInfo',
  'SchoolSchedule'
]);

const ALLOWED_PARAMS = new Set([
  'Type',
  'pIndex',
  'pSize',
  'SCHUL_NM',
  'ATPT_OFCDC_SC_CODE',
  'SD_SCHUL_CODE',
  'ALL_TI_YMD',
  'GRADE',
  'CLASS_NM',
  'MLSV_YMD',
  'AA_FROM_YMD',
  'AA_TO_YMD'
]);

const DATE_RE = /^\d{8}$/;
const CODE_RE = /^[A-Za-z0-9]{1,10}$/;
const SCHOOL_CODE_RE = /^\d{1,12}$/;

function sendError(res, status, message) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json({ error: message });
}

function validateRequest(urlPath, params) {
  if (!ALLOWED_ENDPOINTS.has(urlPath)) return '지원하지 않는 NEIS API입니다.';

  for (const [key, value] of Object.entries(params)) {
    if (!ALLOWED_PARAMS.has(key)) return '허용되지 않는 요청 항목이 포함되어 있습니다.';
    if (typeof value !== 'string' || value.length > 100) return '요청 항목의 형식이 올바르지 않습니다.';
  }

  const required = {
    schoolInfo: ['SCHUL_NM'],
    elsTimetable: ['ATPT_OFCDC_SC_CODE', 'SD_SCHUL_CODE', 'ALL_TI_YMD', 'GRADE', 'CLASS_NM'],
    misTimetable: ['ATPT_OFCDC_SC_CODE', 'SD_SCHUL_CODE', 'ALL_TI_YMD', 'GRADE', 'CLASS_NM'],
    hisTimetable: ['ATPT_OFCDC_SC_CODE', 'SD_SCHUL_CODE', 'ALL_TI_YMD', 'GRADE', 'CLASS_NM'],
    mealServiceDietInfo: ['ATPT_OFCDC_SC_CODE', 'SD_SCHUL_CODE', 'MLSV_YMD'],
    SchoolSchedule: ['ATPT_OFCDC_SC_CODE', 'SD_SCHUL_CODE', 'AA_FROM_YMD', 'AA_TO_YMD']
  }[urlPath];

  if (required.some(key => !params[key])) return '필수 요청 항목이 누락되었습니다.';

  if (params.ATPT_OFCDC_SC_CODE && !CODE_RE.test(params.ATPT_OFCDC_SC_CODE)) return '교육청 코드가 올바르지 않습니다.';
  if (params.SD_SCHUL_CODE && !SCHOOL_CODE_RE.test(params.SD_SCHUL_CODE)) return '학교 코드가 올바르지 않습니다.';
  if (params.SCHUL_NM && (params.SCHUL_NM.trim().length < 1 || params.SCHUL_NM.length > 50)) return '학교 이름이 올바르지 않습니다.';
  for (const key of ['ALL_TI_YMD', 'MLSV_YMD', 'AA_FROM_YMD', 'AA_TO_YMD']) {
    if (params[key] && !DATE_RE.test(params[key])) return '날짜 형식은 YYYYMMDD여야 합니다.';
  }
  if (params.pIndex && (!/^\d{1,5}$/.test(params.pIndex) || Number(params.pIndex) < 1)) return '페이지 값이 올바르지 않습니다.';
  if (params.pSize && (!/^\d{1,3}$/.test(params.pSize) || Number(params.pSize) < 1 || Number(params.pSize) > 300)) return '조회 개수가 올바르지 않습니다.';
  if (params.GRADE && !/^\d{1,2}$/.test(params.GRADE)) return '학년 값이 올바르지 않습니다.';
  if (params.CLASS_NM && !/^\d{1,3}$/.test(params.CLASS_NM)) return '반 값이 올바르지 않습니다.';
  if (params.AA_FROM_YMD && params.AA_TO_YMD && params.AA_FROM_YMD > params.AA_TO_YMD) return '조회 날짜 범위가 올바르지 않습니다.';

  return null;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return sendError(res, 405, 'GET 요청만 허용됩니다.');

  const NEIS_KEY = process.env.MY_NEIS_KEY || process.env.NEIS_API_KEY || process.env.NEIS_KEY;
  if (!NEIS_KEY) return sendError(res, 500, '서버의 NEIS API 설정을 확인해 주세요.');

  const query = req.query || {};
  const urlPath = typeof query.urlPath === 'string' ? query.urlPath : '';
  const params = {};

  for (const [key, value] of Object.entries(query)) {
    if (key === 'urlPath') continue;
    if (Array.isArray(value) || typeof value !== 'string') {
      return sendError(res, 400, '요청 항목의 형식이 올바르지 않습니다.');
    }
    params[key] = value;
  }

  const validationError = validateRequest(urlPath, params);
  if (validationError) return sendError(res, 400, validationError);

  // Preserve the exact query parameters supplied by the existing web client.
  // Do not inject defaults here: the production proxy forwards caller parameters as-is.
  const searchParams = new URLSearchParams({ KEY: NEIS_KEY, ...params });

  const cacheSeconds = urlPath === 'schoolInfo' ? 60 : urlPath === 'SchoolSchedule' ? 900 : 300;
  res.setHeader('Cache-Control', `public, s-maxage=${cacheSeconds}, stale-while-revalidate=600`);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const upstream = await fetch(
      `https://open.neis.go.kr/hub/${urlPath}?${searchParams.toString()}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal
      }
    );

    if (!upstream.ok) {
      const upstreamBody = await upstream.text();
      console.error('NEIS upstream HTTP error:', upstream.status, upstreamBody.slice(0, 1000));
      return sendError(res, 502, `학교 정보 서버 오류 (HTTP ${upstream.status}). Vercel 로그를 확인해 주세요.`);
    }

    const data = await upstream.json();
    return res.status(200).json(data);
  } catch (error) {
    console.error('NEIS proxy error:', error && error.name ? error.name : 'unknown');
    return sendError(res, error && error.name === 'AbortError' ? 504 : 502,
      error && error.name === 'AbortError'
        ? '학교 정보 서버 응답 시간이 초과되었습니다.'
        : '학교 정보 서버에 연결할 수 없습니다.');
  } finally {
    clearTimeout(timeout);
  }
}
