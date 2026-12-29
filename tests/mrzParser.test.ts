import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { GlobalOcrExtractRequest } from '../src/server/ocr/types.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-mrz-p2-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

const TEST_HMAC_SECRET = 'test-mrz-p2-hmac-secret-minimum-32-chars-ok';
const TEST_ENC_KEY = crypto.randomBytes(32);
process.env.JWT_ACCESS_SECRET = 'test-mrz-p2-jwt-secret-key-2026-ok';
process.env.NODE_ENV = 'test';

const REF_DATE = new Date('2026-12-27T12:00:00.000Z');

function mrzCd(field: string): string {
  const weights = [7, 3, 1];
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    const ch = field[i];
    const v =
      ch >= '0' && ch <= '9'
        ? ch.charCodeAt(0) - 48
        : ch >= 'A' && ch <= 'Z'
          ? ch.charCodeAt(0) - 55
          : 0;
    sum += v * weights[i % 3];
  }
  return String(sum % 10);
}

function buildTd1(opts: {
  docCode?: string;
  issuing: string;
  nationality: string;
  docNumber: string;
  dob: string;
  sex: string;
  expiry: string;
  surname: string;
  given: string;
  optional1?: string;
  optional2?: string;
}): [string, string, string] {
  const docCode = (opts.docCode ?? 'I<').padEnd(2, '<').slice(0, 2);
  const issuing = opts.issuing.padEnd(3, '<').slice(0, 3);
  const nationality = opts.nationality.padEnd(3, '<').slice(0, 3);
  let docField: string;
  let docCheck: string;
  let opt1: string;

  if (opts.docNumber.length > 9) {
    const base = opts.docNumber.slice(0, 9);
    const ext = opts.docNumber.slice(9);
    const fullCd = mrzCd(`${base}${ext}`);
    docField = base;
    docCheck = '<';
    opt1 = `${ext}${fullCd}${(opts.optional1 ?? '').slice(0, 14)}`.padEnd(15, '<').slice(0, 15);
  } else {
    docField = opts.docNumber.padEnd(9, '<').slice(0, 9);
    docCheck = mrzCd(docField);
    opt1 = (opts.optional1 ?? '').padEnd(15, '<').slice(0, 15);
  }

  const line1 = `${docCode}${issuing}${docField}${docCheck}${opt1}`;
  const dobCheck = mrzCd(opts.dob);
  const expCheck = mrzCd(opts.expiry);
  const opt2 = (opts.optional2 ?? '').padEnd(11, '<').slice(0, 11);
  const compositeInput = `${line1.slice(5, 30)}${opts.dob}${dobCheck}${opts.expiry}${expCheck}${opt2}`;
  const compositeCheck = mrzCd(compositeInput);
  const line2 = `${opts.dob}${dobCheck}${opts.sex}${opts.expiry}${expCheck}${nationality}${opt2}${compositeCheck}`;
  const nameRaw = `${opts.surname}<<${opts.given.replace(/\s+/g, '<')}`;
  const line3 = nameRaw.padEnd(30, '<').slice(0, 30);
  assert.equal(line1.length, 30);
  assert.equal(line2.length, 30);
  assert.equal(line3.length, 30);
  return [line1, line2, line3];
}

function buildTd2(opts: {
  docCode?: string;
  issuing: string;
  nationality: string;
  docNumber: string;
  dob: string;
  sex: string;
  expiry: string;
  surname: string;
  given: string;
  optional?: string;
}): [string, string] {
  const docCode = (opts.docCode ?? 'I<').padEnd(2, '<').slice(0, 2);
  const issuing = opts.issuing.padEnd(3, '<').slice(0, 3);
  const nationality = opts.nationality.padEnd(3, '<').slice(0, 3);
  const nameRaw = `${opts.surname}<<${opts.given.replace(/\s+/g, '<')}`;
  const line1 = `${docCode}${issuing}${nameRaw}`.padEnd(36, '<').slice(0, 36);
  const docField = opts.docNumber.padEnd(9, '<').slice(0, 9);
  const docCheck = mrzCd(docField);
  const dobCheck = mrzCd(opts.dob);
  const expCheck = mrzCd(opts.expiry);
  const opt = (opts.optional ?? '').padEnd(7, '<').slice(0, 7);
  const compositeInput = `${docField}${docCheck}${opts.dob}${dobCheck}${opts.expiry}${expCheck}${opt}`;
  const compositeCheck = mrzCd(compositeInput);
  const line2 = `${docField}${docCheck}${nationality}${opts.dob}${dobCheck}${opts.sex}${opts.expiry}${expCheck}${opt}${compositeCheck}`;
  assert.equal(line1.length, 36);
  assert.equal(line2.length, 36);
  return [line1, line2];
}

function buildTd3(opts: {
  docCode?: string;
  issuing: string;
  nationality: string;
  docNumber: string;
  dob: string;
  sex: string;
  expiry: string;
  surname: string;
  given: string;
  optional?: string;
  useFillerOptionalCheck?: boolean;
}): [string, string] {
  const docCode = (opts.docCode ?? 'P<').padEnd(2, '<').slice(0, 2);
  const issuing = opts.issuing.padEnd(3, '<').slice(0, 3);
  const nationality = opts.nationality.padEnd(3, '<').slice(0, 3);
  const nameRaw = `${opts.surname}<<${opts.given.replace(/\s+/g, '<')}`;
  const line1 = `${docCode}${issuing}${nameRaw}`.padEnd(44, '<').slice(0, 44);
  const docField = opts.docNumber.padEnd(9, '<').slice(0, 9);
  const docCheck = mrzCd(docField);
  const dobCheck = mrzCd(opts.dob);
  const expCheck = mrzCd(opts.expiry);
  const opt = (opts.optional ?? '').padEnd(14, '<').slice(0, 14);
  const optCheck =
    opts.useFillerOptionalCheck && /^<+$/.test(opt) ? '<' : mrzCd(opt);
  const compositeInput = `${docField}${docCheck}${opts.dob}${dobCheck}${opts.expiry}${expCheck}${opt}${optCheck}`;
  const compositeCheck = mrzCd(compositeInput);
  const line2 = `${docField}${docCheck}${nationality}${opts.dob}${dobCheck}${opts.sex}${opts.expiry}${expCheck}${opt}${optCheck}${compositeCheck}`;
  assert.equal(line1.length, 44);
  assert.equal(line2.length, 44);
  return [line1, line2];
}

async function makeValidImage(seed = 1): Promise<Buffer> {
  const width = 420;
  const height = 300;
  const channels = 3;
  const raw = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const checker = ((Math.floor((x + seed) / 20) + Math.floor(y / 20)) % 2) * 120;
      raw[idx] = (x * 255) / width;
      raw[idx + 1] = (y * 255) / height;
      raw[idx + 2] = 40 + checker;
    }
  }
  return sharp(raw, { raw: { width, height, channels } }).png().toBuffer();
}

function replaceCharAt(str: string, index: number, ch: string): string {
  return str.slice(0, index) + ch + str.slice(index + 1);
}

async function runTests() {
  try {
    const mrz = await import('../src/server/ocr/mrzParser.ts');
    const ocr = await import('../src/server/localOcr.ts');
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');

    // =========================================================================
    // 1. Valid TD3 (2x44) — including different issuing vs nationality, D<<,
    //    filler optional check '<', non-empty optional data, sex markers
    // =========================================================================
    const td3Pk = buildTd3({
      issuing: 'PAK',
      nationality: 'PAK',
      docNumber: 'AB1234567',
      dob: '920820',
      sex: 'M',
      expiry: '310819',
      surname: 'KHAN',
      given: 'ZAIN ALI'
    });
    const rTd3Pk = mrz.parsePassportMrz(td3Pk, { referenceDate: REF_DATE });
    assert.equal(rTd3Pk.status, 'VALID');
    assert.equal(mrz.detectMrzFormat(td3Pk, { referenceDate: REF_DATE }), 'TD3');
    if (rTd3Pk.status === 'VALID') {
      assert.equal(rTd3Pk.data.format, 'TD3');
      assert.equal(rTd3Pk.data.surname, 'KHAN');
      assert.equal(rTd3Pk.data.givenNames, 'ZAIN ALI');
      assert.equal(rTd3Pk.data.fullName, 'ZAIN ALI KHAN');
      assert.equal(rTd3Pk.data.documentNumber, 'AB1234567');
      assert.equal(rTd3Pk.data.issuingCountry, 'PK');
      assert.equal(rTd3Pk.data.nationality, 'PK');
      assert.equal(rTd3Pk.data.dateOfBirth, '1992-08-20');
      assert.equal(rTd3Pk.data.sex, 'M');
      assert.equal(rTd3Pk.data.expiryDate, '2031-08-19');
      assert.equal(rTd3Pk.data.allCheckDigitsValid, true);
      assert.equal(rTd3Pk.data.checkDigits.optionalData, true);
      assert.equal(rTd3Pk.data.checkDigits.composite, true);
      assert.equal(rTd3Pk.data.ocrSubstitutionsApplied, false);
    }

    // Germany special ICAO code D<< + nationality IND + filler optional check '<' + sex 'X'
    const td3De = buildTd3({
      docCode: 'PD',
      issuing: 'D<<',
      nationality: 'IND',
      docNumber: 'C01X00T47',
      dob: '900115',
      sex: 'X',
      expiry: '340630',
      surname: 'SHARMA',
      given: 'PRIYA',
      useFillerOptionalCheck: true
    });
    const rTd3De = mrz.parsePassportMrz(td3De, { referenceDate: REF_DATE });
    assert.equal(rTd3De.status, 'VALID');
    if (rTd3De.status === 'VALID') {
      assert.equal(rTd3De.data.issuingCountry, 'DE');
      assert.equal(rTd3De.data.nationality, 'IN');
      assert.equal(rTd3De.data.sex, 'X');
      assert.equal(rTd3De.data.documentNumber, 'C01X00T47');
    }

    // Non-empty optional data + issuing GBR, nationality USA, sex '<' -> null
    const td3Gb = buildTd3({
      issuing: 'GBR',
      nationality: 'USA',
      docNumber: '551239876',
      dob: '000229', // leap year 2000!
      sex: '<',
      expiry: '351231',
      surname: 'MILLER',
      given: 'ALEX',
      optional: '9876543210'
    });
    const rTd3Gb = mrz.parsePassportMrz(td3Gb, { referenceDate: REF_DATE });
    assert.equal(rTd3Gb.status, 'VALID');
    if (rTd3Gb.status === 'VALID') {
      assert.equal(rTd3Gb.data.issuingCountry, 'GB');
      assert.equal(rTd3Gb.data.nationality, 'US');
      assert.equal(rTd3Gb.data.dateOfBirth, '2000-02-29');
      assert.equal(rTd3Gb.data.sex, null);
    }

    // =========================================================================
    // 2. Valid TD2 (2x36)
    // =========================================================================
    const td2 = buildTd2({
      docCode: 'P<',
      issuing: 'FRA',
      nationality: 'MAR',
      docNumber: 'D23145890',
      dob: '850412',
      sex: 'F',
      expiry: '320901',
      surname: 'BENALI',
      given: 'NADIA'
    });
    const rTd2 = mrz.parsePassportMrz(td2, { referenceDate: REF_DATE });
    assert.equal(rTd2.status, 'VALID');
    assert.equal(mrz.detectMrzFormat(td2, { referenceDate: REF_DATE }), 'TD2');
    if (rTd2.status === 'VALID') {
      assert.equal(rTd2.data.format, 'TD2');
      assert.equal(rTd2.data.issuingCountry, 'FR');
      assert.equal(rTd2.data.nationality, 'MA');
      assert.equal(rTd2.data.fullName, 'NADIA BENALI');
      assert.equal(rTd2.data.documentNumber, 'D23145890');
      assert.equal(rTd2.data.dateOfBirth, '1985-04-12');
      assert.equal(rTd2.data.sex, 'F');
      assert.equal(rTd2.data.expiryDate, '2032-09-01');
      assert.equal(rTd2.data.checkDigits.optionalData, null);
      assert.equal(rTd2.data.checkDigits.composite, true);
    }

    // =========================================================================
    // 3. Valid TD1 (3x30) — standard 9-char & extended >9-char document numbers
    // =========================================================================
    const td1 = buildTd1({
      docCode: 'ID',
      issuing: 'NLD',
      nationality: 'TUR',
      docNumber: 'D23145890',
      dob: '940711',
      sex: 'F',
      expiry: '330710',
      surname: 'YILMAZ',
      given: 'ELIF'
    });
    const rTd1 = mrz.parsePassportMrz(td1, { referenceDate: REF_DATE });
    assert.equal(rTd1.status, 'VALID');
    assert.equal(mrz.detectMrzFormat(td1, { referenceDate: REF_DATE }), 'TD1');
    if (rTd1.status === 'VALID') {
      assert.equal(rTd1.data.format, 'TD1');
      assert.equal(rTd1.data.issuingCountry, 'NL');
      assert.equal(rTd1.data.nationality, 'TR');
      assert.equal(rTd1.data.fullName, 'ELIF YILMAZ');
      assert.equal(rTd1.data.documentNumber, 'D23145890');
      assert.equal(rTd1.data.dateOfBirth, '1994-07-11');
      assert.equal(rTd1.data.expiryDate, '2033-07-10');
      assert.equal(rTd1.data.sex, 'F');
      assert.equal(rTd1.data.checkDigits.optionalData, null);
      assert.equal(rTd1.data.checkDigits.composite, true);
    }

    // Extended TD1 doc number (>9 chars)
    const td1Ext = buildTd1({
      docCode: 'I<',
      issuing: 'CAN',
      nationality: 'CAN',
      docNumber: 'AB1234567890',
      dob: '881205',
      sex: 'M',
      expiry: '321204',
      surname: 'CHEN',
      given: 'WEI'
    });
    const rTd1Ext = mrz.parsePassportMrz(td1Ext, { referenceDate: REF_DATE });
    assert.equal(rTd1Ext.status, 'VALID');
    if (rTd1Ext.status === 'VALID') {
      assert.equal(rTd1Ext.data.documentNumber, 'AB1234567890');
      assert.equal(rTd1Ext.data.issuingCountry, 'CA');
      assert.equal(rTd1Ext.data.nationality, 'CA');
    }

    // =========================================================================
    // 4. Invalid line lengths
    // =========================================================================
    const td3ShortLine2 = [td3Pk[0], td3Pk[1].slice(0, 43)];
    assert.equal(mrz.parsePassportMrz(td3ShortLine2, { referenceDate: REF_DATE }).status, 'INVALID');
    const td3ShortLine1 = [td3Pk[0].slice(0, 43), td3Pk[1]];
    assert.equal(mrz.parsePassportMrz(td3ShortLine1, { referenceDate: REF_DATE }).status, 'INVALID');
    const td2Long = [td2[0] + '<', td2[1] + '<'];
    assert.equal(mrz.parsePassportMrz(td2Long, { referenceDate: REF_DATE }).status, 'INVALID');
    const td1ShortLine3 = [td1[0], td1[1], td1[2].slice(0, 29)];
    const rTd1Short = mrz.parsePassportMrz(td1ShortLine3, { referenceDate: REF_DATE });
    assert.equal(rTd1Short.status, 'INVALID');
    if (rTd1Short.status === 'INVALID') {
      assert.ok(rTd1Short.errors.includes('INVALID_LINE_LENGTH'));
    }

    // =========================================================================
    // 5. Invalid characters, invalid sex, digits in name, bogus format-only lines
    // =========================================================================
    const badCharTd3 = [replaceCharAt(td3Pk[0], 10, '$'), td3Pk[1]];
    const rBadChar = mrz.parsePassportMrz(badCharTd3, { referenceDate: REF_DATE });
    assert.equal(rBadChar.status, 'INVALID');
    if (rBadChar.status === 'INVALID') {
      assert.ok(rBadChar.errors.includes('INVALID_CHARACTERS'));
    }

    const digitInName = [replaceCharAt(td3Pk[0], 6, '9'), td3Pk[1]];
    const rDigitName = mrz.parsePassportMrz(digitInName, { referenceDate: REF_DATE });
    assert.equal(rDigitName.status, 'INVALID');
    if (rDigitName.status === 'INVALID') {
      assert.ok(rDigitName.errors.includes('INVALID_NAME'));
    }

    const badSex = [td3Pk[0], replaceCharAt(td3Pk[1], 20, 'Z')];
    const rBadSex = mrz.parsePassportMrz(badSex, { referenceDate: REF_DATE });
    assert.equal(rBadSex.status, 'INVALID');
    if (rBadSex.status === 'INVALID') {
      assert.ok(rBadSex.errors.includes('INVALID_SEX'));
    }

    // Exact 44-char lines with valid length & 'P<' prefix, but garbage check digits -> INVALID!
    const lengthOnlyTrap = [
      'P<PAKFAKE<<PERSON<<<<<<<<<<<<<<<<<<<<<<<<<<<',
      '1234567890PAK9901010M3001010<<<<<<<<<<<<<<00'
    ];
    assert.equal(mrz.parsePassportMrz(lengthOnlyTrap, { referenceDate: REF_DATE }).status, 'INVALID');
    assert.equal(mrz.detectMrzFormat(lengthOnlyTrap, { referenceDate: REF_DATE }), null);

    // Non-MRZ plain text -> NOT_FOUND
    assert.equal(
      mrz.parsePassportMrz(['NATIONAL IDENTITY CARD', 'Name: Ayesha Khan'], { referenceDate: REF_DATE }).status,
      'NOT_FOUND'
    );

    // =========================================================================
    // 6. Incorrect check digits (each tested independently)
    // =========================================================================
    const flipDigit = (d: string) => String((Number(d) + 1) % 10);

    // TD3 doc number check digit wrong
    const badDocCd = [td3Pk[0], replaceCharAt(td3Pk[1], 9, flipDigit(td3Pk[1][9]))];
    const rBadDoc = mrz.parsePassportMrz(badDocCd, { referenceDate: REF_DATE });
    assert.equal(rBadDoc.status, 'INVALID');
    if (rBadDoc.status === 'INVALID') assert.equal(rBadDoc.checkDigits?.documentNumber, false);

    // TD3 DOB check digit wrong
    const badDobCd = [td3Pk[0], replaceCharAt(td3Pk[1], 19, flipDigit(td3Pk[1][19]))];
    const rBadDob = mrz.parsePassportMrz(badDobCd, { referenceDate: REF_DATE });
    assert.equal(rBadDob.status, 'INVALID');
    if (rBadDob.status === 'INVALID') assert.equal(rBadDob.checkDigits?.dateOfBirth, false);

    // TD3 expiry check digit wrong
    const badExpCd = [td3Pk[0], replaceCharAt(td3Pk[1], 27, flipDigit(td3Pk[1][27]))];
    const rBadExp = mrz.parsePassportMrz(badExpCd, { referenceDate: REF_DATE });
    assert.equal(rBadExp.status, 'INVALID');
    if (rBadExp.status === 'INVALID') assert.equal(rBadExp.checkDigits?.expiryDate, false);

    // TD3 optional check digit wrong (non-empty optional data)
    const badOptCd = [td3Gb[0], replaceCharAt(td3Gb[1], 42, flipDigit(td3Gb[1][42]))];
    const rBadOpt = mrz.parsePassportMrz(badOptCd, { referenceDate: REF_DATE });
    assert.equal(rBadOpt.status, 'INVALID');
    if (rBadOpt.status === 'INVALID') assert.equal(rBadOpt.checkDigits?.optionalData, false);

    // TD3 composite check digit wrong ONLY (all individual check digits still pass!)
    const badCompCd = [td3Pk[0], replaceCharAt(td3Pk[1], 43, flipDigit(td3Pk[1][43]))];
    const rBadComp = mrz.parsePassportMrz(badCompCd, { referenceDate: REF_DATE });
    assert.equal(rBadComp.status, 'INVALID');
    if (rBadComp.status === 'INVALID') {
      assert.equal(rBadComp.checkDigits?.documentNumber, true);
      assert.equal(rBadComp.checkDigits?.dateOfBirth, true);
      assert.equal(rBadComp.checkDigits?.expiryDate, true);
      assert.equal(rBadComp.checkDigits?.composite, false);
    }

    // TD2 composite wrong
    const badTd2Comp = [td2[0], replaceCharAt(td2[1], 35, flipDigit(td2[1][35]))];
    assert.equal(mrz.parsePassportMrz(badTd2Comp, { referenceDate: REF_DATE }).status, 'INVALID');

    // TD1 composite wrong
    const badTd1Comp = [td1[0], replaceCharAt(td1[1], 29, flipDigit(td1[1][29])), td1[2]];
    assert.equal(mrz.parsePassportMrz(badTd1Comp, { referenceDate: REF_DATE }).status, 'INVALID');

    // =========================================================================
    // 7. Date handling: century policy, impossible dates, ambiguous edge,
    //    and keeping expiry validation separate from parsing
    // =========================================================================
    assert.equal(mrz.parseMrzDate('920820', 'dob', REF_DATE).isoDate, '1992-08-20');
    assert.equal(mrz.parseMrzDate('261227', 'dob', REF_DATE).isoDate, '2026-12-27');
    assert.equal(mrz.parseMrzDate('261228', 'dob', REF_DATE).isoDate, '1926-12-28'); // day after refDate -> 1926
    assert.equal(mrz.parseMrzDate('000229', 'dob', REF_DATE).isoDate, '2000-02-29'); // valid leap year
    assert.equal(mrz.parseMrzDate('230229', 'dob', REF_DATE).ok, false); // non-leap year
    assert.equal(mrz.parseMrzDate('990230', 'dob', REF_DATE).ok, false); // Feb 30 impossible
    assert.equal(mrz.parseMrzDate('991301', 'dob', REF_DATE).ok, false); // Month 13 impossible
    assert.equal(mrz.parseMrzDate('000000', 'dob', REF_DATE).ok, false);
    assert.equal(mrz.parseMrzDate('310819', 'expiry', REF_DATE).isoDate, '2031-08-19');
    assert.equal(mrz.parseMrzDate('190510', 'expiry', REF_DATE).isoDate, '2019-05-10'); // expired but parses cleanly
    const ambigExp = mrz.parseMrzDate('760101', 'expiry', REF_DATE); // 1976 vs 2076 (50 yrs away)
    assert.equal(ambigExp.ok, false);
    assert.equal(ambigExp.reason, 'AMBIGUOUS_CENTURY');

    // Valid MRZ with expired date STILL parses as VALID (expiry check is separate!)
    const expiredTd3 = buildTd3({
      issuing: 'PAK',
      nationality: 'PAK',
      docNumber: 'ZX9876543',
      dob: '900101',
      sex: 'M',
      expiry: '220101',
      surname: 'ALI',
      given: 'OMAR'
    });
    const rExpired = mrz.parsePassportMrz(expiredTd3, { referenceDate: REF_DATE });
    assert.equal(rExpired.status, 'VALID');
    if (rExpired.status === 'VALID') {
      assert.equal(rExpired.data.expiryDate, '2022-01-01');
    }

    // Impossible date even with matching check digits -> INVALID
    const impossibleDateTd3 = buildTd3({
      issuing: 'PAK',
      nationality: 'PAK',
      docNumber: 'ZX9876543',
      dob: '990230',
      sex: 'M',
      expiry: '310101',
      surname: 'ALI',
      given: 'OMAR'
    });
    const rImp = mrz.parsePassportMrz(impossibleDateTd3, { referenceDate: REF_DATE });
    assert.equal(rImp.status, 'INVALID');
    if (rImp.status === 'INVALID') assert.ok(rImp.errors.includes('INVALID_DATE'));

    // =========================================================================
    // 8. Cautious OCR substitution cases
    // =========================================================================
    // Recoverable: 'O' instead of '0' in DOB '920820' (check digits & composite valid!)
    const ocrDobLine2 = replaceCharAt(td3Pk[1], 15, 'O'); // '92O820'
    const rRecover = mrz.parsePassportMrz([td3Pk[0], ocrDobLine2], { referenceDate: REF_DATE });
    assert.equal(rRecover.status, 'VALID');
    if (rRecover.status === 'VALID') {
      assert.equal(rRecover.data.dateOfBirth, '1992-08-20');
      assert.equal(rRecover.data.ocrSubstitutionsApplied, true);
      assert.equal(rRecover.data.ocrSubstitutionCount, 1);
    }

    // Non-recoverable: 'O' in alphanumeric document number MUST NOT be silently rewritten
    const td3NumZero = buildTd3({
      issuing: 'PAK',
      nationality: 'PAK',
      docNumber: 'AB1234560',
      dob: '920820',
      sex: 'M',
      expiry: '310819',
      surname: 'KHAN',
      given: 'ZAIN'
    });
    const ocrDocNumCorrupt = [td3NumZero[0], replaceCharAt(td3NumZero[1], 8, 'O')];
    assert.equal(mrz.parsePassportMrz(ocrDocNumCorrupt, { referenceDate: REF_DATE }).status, 'INVALID');

    // Non-recoverable: 'O' in DOB plus wrong composite check digit -> REJECTED!
    const badSubComp = replaceCharAt(ocrDobLine2, 43, flipDigit(ocrDobLine2[43]));
    assert.equal(mrz.parsePassportMrz([td3Pk[0], badSubComp], { referenceDate: REF_DATE }).status, 'INVALID');

    // =========================================================================
    // 9. parseIdentityOcrText integration (no rawText leak, confidence gate)
    // =========================================================================
    const lowConfValidMrz = ocr.parseIdentityOcrText({
      documentType: 'PASSPORT',
      rawText: `${td3Pk[0]}\n${td3Pk[1]}`,
      confidencePercent: 30,
      referenceDate: REF_DATE
    });
    assert.equal(lowConfValidMrz.mrzStatus, 'VALID');
    assert.equal(lowConfValidMrz.detectedMrzFormat, 'TD3');
    assert.equal(lowConfValidMrz.fields.documentNumber, 'AB1234567');
    assert.equal(lowConfValidMrz.fields.nationality, 'PK');
    assert.equal(lowConfValidMrz.fields.sex, 'M');
    assert.equal(JSON.stringify(lowConfValidMrz).includes(td3Pk[0]), false);

    const lowConfInvalidMrz = ocr.parseIdentityOcrText({
      documentType: 'PASSPORT',
      rawText: `${badCompCd[0]}\n${badCompCd[1]}`,
      confidencePercent: 30,
      referenceDate: REF_DATE
    });
    assert.equal(lowConfInvalidMrz.mrzStatus, 'INVALID');
    assert.equal(lowConfInvalidMrz.fields.documentNumber, null);

    // =========================================================================
    // 10. End-to-end decision rules via submitWorkerIdentityVerification
    // =========================================================================
    const db = await dbMod.getDb();
    const storage = new storageMod.LocalEncryptedIdentityStorage({
      workspaceRoot: tmpDir,
      encryptionKey: TEST_ENC_KEY
    });
    const paidAt = '2026-12-20T12:00:00.000Z';
    const deadlineAt = '2027-01-19T12:00:00.000Z';
    const seedWorker = (id: string) => {
      db.run(
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, phone_verified, is_legacy_account,
          registration_fee_status, registration_fee_mode,
          registration_fee_paid_at, onboarding_deadline_at,
          identity_verification_status, created_at, updated_at
        ) VALUES (?, ?, 'hash', 'Worker', 'USER', 'PK', 1, 1, 0, 'PAID', 'LIVE', ?, ?, 'NOT_STARTED', ?, ?)`,
        [id, `${id}@example.test`, paidAt, deadlineAt, paidAt, paidAt]
      );
    };
    const docImg = await makeValidImage(1);
    const selfieImg = await makeValidImage(2);

    // 10a. Invalid MRZ on passport MUST produce INCONCLUSIVE -> RESUBMISSION_REQUIRED
    seedWorker('w-invalid-mrz');
    const invalidMrzOcr = {
      engineName: 'spy-mrz-invalid',
      async extract(_req: GlobalOcrExtractRequest) {
        return {
          status: 'EXTRACTED' as const,
          engine: 'spy-mrz-invalid',
          fields: {
            legalFullName: 'Zain Ali Khan',
            dateOfBirth: '1992-08-20',
            documentNumber: 'AB1234567',
            expiryDate: '2031-08-19',
            documentCountry: 'PK',
            detectedMrzFormat: 'TD3' as const,
            mrzStatus: 'INVALID' as const
          }
        };
      }
    };
    const resInvalid = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-invalid-mrz',
      metadataInput: {
        documentType: 'PASSPORT',
        legalFullName: 'Zain Ali Khan',
        dateOfBirth: '1992-08-20',
        documentCountry: 'PK',
        documentNumber: 'AB1234567'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_DATA_PAGE', originalFileName: 'p.png', declaredMimeType: 'image/png', buffer: docImg },
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: { storage, hmacSecret: TEST_HMAC_SECRET, ocrExtractor: invalidMrzOcr, now: () => REF_DATE }
    });
    assert.equal(resInvalid.ok, true);
    if (resInvalid.ok) {
      assert.equal(resInvalid.data.status, 'RESUBMISSION_REQUIRED');
      const ocrCheck = resInvalid.data.checks.find((c) => c.check === 'LOCAL_OCR_EXTRACTION');
      assert.equal(ocrCheck?.outcome, 'INCONCLUSIVE');
      assert.equal(JSON.stringify(resInvalid.data).includes('AB1234567'), false);
    }

    // 10b. Valid MRZ with mismatching passport details MUST still FAIL -> RESUBMISSION_REQUIRED
    seedWorker('w-valid-mrz-mismatch');
    const validMrzMismatchOcr = {
      engineName: 'spy-mrz-valid',
      async extract(_req: GlobalOcrExtractRequest) {
        return {
          status: 'EXTRACTED' as const,
          engine: 'spy-mrz-valid',
          fields: {
            legalFullName: 'Zain Ali Khan',
            dateOfBirth: '1992-08-20',
            documentNumber: 'AB1234567',
            expiryDate: '2031-08-19',
            documentCountry: 'PK',
            nationality: 'PK',
            sex: 'M' as const,
            detectedMrzFormat: 'TD3' as const,
            mrzStatus: 'VALID' as const
          }
        };
      }
    };
    const resMismatch = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-valid-mrz-mismatch',
      metadataInput: {
        documentType: 'PASSPORT',
        legalFullName: 'Other Person',
        dateOfBirth: '1992-08-20',
        documentCountry: 'PK',
        documentNumber: 'AB9999999'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_DATA_PAGE', originalFileName: 'p.png', declaredMimeType: 'image/png', buffer: docImg },
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: { storage, hmacSecret: TEST_HMAC_SECRET, ocrExtractor: validMrzMismatchOcr, now: () => REF_DATE }
    });
    assert.equal(resMismatch.ok, true);
    if (resMismatch.ok) {
      assert.equal(resMismatch.data.status, 'RESUBMISSION_REQUIRED');
      const cmp = resMismatch.data.checks.find((c) => c.check === 'EXTRACTED_DETAILS_COMPARISON');
      assert.equal(cmp?.outcome, 'FAIL');
      for (const providerCheck of idvMod.PAID_PROVIDER_CHECK_NAMES) {
        assert.equal(
          resMismatch.data.checks.find((c) => c.check === providerCheck)?.outcome,
          'PROVIDER_NOT_CONFIGURED'
        );
      }
      assert.equal(JSON.stringify(resMismatch.data).includes('AB1234567'), false);
      assert.equal(JSON.stringify(resMismatch.data).includes('AB9999999'), false);
    }

    // 10c. Valid MRZ with expired passport MUST fail DOCUMENT_EXPIRY_CHECK -> RESUBMISSION_REQUIRED
    seedWorker('w-valid-mrz-expired');
    const validMrzExpiredOcr = {
      engineName: 'spy-mrz-expired',
      async extract(_req: GlobalOcrExtractRequest) {
        return {
          status: 'EXTRACTED' as const,
          engine: 'spy-mrz-expired',
          fields: {
            legalFullName: 'Omar Ali',
            dateOfBirth: '1990-01-01',
            documentNumber: 'ZX9876543',
            expiryDate: '2022-01-01',
            documentCountry: 'PK',
            detectedMrzFormat: 'TD3' as const,
            mrzStatus: 'VALID' as const
          }
        };
      }
    };
    const resExpired = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-valid-mrz-expired',
      metadataInput: {
        documentType: 'PASSPORT',
        legalFullName: 'Omar Ali',
        dateOfBirth: '1990-01-01',
        documentCountry: 'PK',
        documentNumber: 'ZX9876543'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_DATA_PAGE', originalFileName: 'p.png', declaredMimeType: 'image/png', buffer: docImg },
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: { storage, hmacSecret: TEST_HMAC_SECRET, ocrExtractor: validMrzExpiredOcr, now: () => REF_DATE }
    });
    assert.equal(resExpired.ok, true);
    if (resExpired.ok) {
      assert.equal(resExpired.data.status, 'RESUBMISSION_REQUIRED');
      assert.equal(resExpired.data.checks.find((c) => c.check === 'DOCUMENT_EXPIRY_CHECK')?.outcome, 'FAIL');
    }

    console.log('PASS: mrzParser tests');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
