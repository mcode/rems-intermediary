const assert = require('node:assert/strict');
const { test } = require('node:test');
const axios = require('axios');
const { XMLParser } = require('fast-xml-parser');
const routing = require('../src/hooks/hookProxy');
const logger = require('../src/lib/winston').default.get('application');
const { translateScriptRems } = require('../src/lib/ncpdpFhirTranslation');

const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false });
const admin = 'http://example.test/4_0_0/GuidanceResponse';
const pharmacyNpi = '1234567893';
const reason = { code: 'patient-not-enrolled', text: 'Patient enrollment required' };

function script({
  type = 'REMSRequest',
  version = '2023011',
  messageId = 'message-01',
  caseId
} = {}) {
  return `<Message DatatypesVersion="${version}" TransportVersion="${version}"
      TransactionDomain="SCRIPT" TransactionVersion="${version}"
      StructuresVersion="${version}" ECLVersion="${version}">
    <Header>
      <To Qualifier="REMS">50458002800</To>
      <From Qualifier="P">Pharmacy123</From>
      <MessageID>${messageId}</MessageID>
    </Header>
    <Body>
      <${type}>
        <REMSReferenceID>reference-01</REMSReferenceID>
        <Patient><HumanPatient>
          <Names><Name><FirstName>Test</FirstName><LastName>Patient</LastName></Name></Names>
          <DateOfBirth><Date>1990-01-01</Date></DateOfBirth>
        </HumanPatient></Patient>
        <Pharmacy><Identification><NCPDPID>Pharmacy123</NCPDPID><NPI>${pharmacyNpi}</NPI></Identification></Pharmacy>
        <MedicationPrescribed><DrugCoded><NDC>50458002800</NDC></DrugCoded></MedicationPrescribed>
        ${
          caseId
            ? `<Request><SolicitedModel><REMSCaseID>${caseId}</REMSCaseID></SolicitedModel></Request>`
            : ''
        }
      </${type}>
    </Body>
  </Message>`;
}

function decision(operation, status, { caseId, issues = [], rda, patientId } = {}) {
  const fields = [];
  if (caseId) fields.push({ name: 'case_number', valueString: caseId });
  if (patientId) fields.push({ name: 'rems_patient_id', valueString: patientId });
  if (rda) {
    fields.push({
      name: 'authorizationPeriod',
      valuePeriod: { start: '2026-12-17', end: '2026-12-24' }
    });
  }
  const guidance = {
    resourceType: 'GuidanceResponse',
    status,
    requestIdentifier: { value: 'reference-01' },
    outputParameters: { reference: '#output' },
    ...(rda && { identifier: [{ type: { coding: [{ code: 'rda' }] }, value: rda }] }),
    contained: [
      { resourceType: 'Parameters', id: 'output', parameter: fields },
      {
        resourceType: 'OperationOutcome',
        id: 'outcome',
        issue: issues.map(({ code, text }) => ({
          details: { coding: [{ code }], text }
        }))
      }
    ]
  };
  return {
    status: 200,
    data: {
      resourceType: 'Parameters',
      parameter: [{ name: operation, resource: guidance }]
    }
  };
}

function setup(t, respond, pharmacyIds = '{}') {
  const oldPharmacyIds = process.env.TRANSLATION_PHARMACY_IDS;
  const oldLogPayloads = process.env.TRANSLATION_LOG_PAYLOADS;
  process.env.TRANSLATION_PHARMACY_IDS = pharmacyIds;
  process.env.TRANSLATION_LOG_PAYLOADS = 'false';
  t.after(() => {
    if (oldPharmacyIds === undefined) delete process.env.TRANSLATION_PHARMACY_IDS;
    else process.env.TRANSLATION_PHARMACY_IDS = oldPharmacyIds;
    if (oldLogPayloads === undefined) delete process.env.TRANSLATION_LOG_PAYLOADS;
    else process.env.TRANSLATION_LOG_PAYLOADS = oldLogPayloads;
  });
  const route = t.mock.method(routing, 'getServiceConnection', async () => ({
    toEtasu: admin + '/$rems-etasu'
  }));
  const upstream = t.mock.method(axios, 'post', respond);
  const logs = t.mock.method(logger, 'info', () => {});
  return { route, upstream, logs };
}

function parameters(call) {
  const [endpoint, payload, options] = call.arguments;
  assert.equal(payload.resourceType, 'Parameters');
  assert.equal(options.headers['Content-Type'], 'application/fhir+json');
  return {
    endpoint,
    ...Object.fromEntries(payload.parameter.map(({ name, ...value }) => [name, value]))
  };
}

test('translates initiation to ETASU, keeping the patient ID separate from the case ID', async t => {
  const { route, upstream } = setup(
    t,
    async () =>
      decision('rems-etasu', 'data-required', {
        caseId: 'CASE-42',
        patientId: 'PATIENT-99',
        issues: [{ code: 'pharmacy-not-certified', text: 'Pharmacy enrollment required' }]
      }),
    '{"1234567893":"pharmacy-demo"}'
  );
  const raw = await translateScriptRems(
    script({ type: 'REMSInitiationRequest', version: '2024011' }),
    'REMSInitiationRequest'
  );
  const message = parser.parse(raw).Message;
  for (const attr of [
    'DatatypesVersion',
    'TransportVersion',
    'TransactionVersion',
    'StructuresVersion',
    'ECLVersion'
  ]) {
    assert.equal(message['@_' + attr], '2024011');
  }
  assert.equal(message.Header.RelatesToMessageID, 'message-01');
  const response = message.Body.REMSInitiationResponse;
  assert.equal(response.Patient.HumanPatient.Identification.REMSPatientID, 'PATIENT-99');
  assert.equal(response.REMSReferenceID, 'reference-01');
  assert.deepEqual(response.Response.ResponseStatus.Open, {
    REMSCaseID: 'CASE-42',
    REMSNote: 'Pharmacy enrollment required'
  });
  assert.equal(route.mock.calls[0].arguments[0].code, '50458-028-00');
  const sent = parameters(upstream.mock.calls[0]);
  assert.equal(sent.endpoint, admin + '/$rems-etasu');
  assert.equal(sent.medication.resource.code.coding[0].code, '2119387');
  assert.equal(sent.pharmacy.resource.id, 'pharmacy-demo');
  assert.equal(sent.pharmacy.resource.identifier[0].value, pharmacyNpi);
  assert.equal(sent.requestIdentifier.valueIdentifier.value, 'reference-01');
});

test('a Closed initiation and a denial do not block a later case-less approval', async t => {
  const replies = [
    decision('rems-etasu', 'failure', { issues: [reason] }),
    decision('rems-rda', 'data-required', { issues: [reason] }),
    decision('rems-rda', 'success', { caseId: 'CASE-42', rda: 'RDA-123' })
  ];
  const { upstream, logs } = setup(t, async () => replies.shift());
  const initiation = parser.parse(
    await translateScriptRems(
      script({ type: 'REMSInitiationRequest', messageId: 'initial' }),
      'REMSInitiationRequest'
    )
  ).Message;
  assert.equal(
    initiation.Body.REMSInitiationResponse.Response.ResponseStatus.Closed.ClosedReasonCode,
    'EM'
  );
  const denied = parser.parse(
    await translateScriptRems(script({ messageId: 'first' }), 'REMSRequest')
  ).Message;
  const deniedStatus = denied.Body.REMSResponse.Response.ResponseStatus.Denied;
  assert.equal(deniedStatus.DeniedReasonCode, 'EM');
  assert.equal(deniedStatus.REMSCaseID, undefined);
  const retried = parser.parse(
    await translateScriptRems(script({ messageId: 'retry' }), 'REMSRequest')
  ).Message;
  assert.deepEqual(retried.Body.REMSResponse.Response.ResponseStatus.Approved, {
    REMSCaseID: 'CASE-42',
    REMSAuthorizationNumber: 'RDA-123',
    AuthorizationPeriod: {
      EffectiveDate: { Date: '2026-12-17' },
      ExpirationDate: { Date: '2026-12-24' }
    }
  });
  assert.equal(upstream.mock.calls.length, 3);
  for (const call of upstream.mock.calls.slice(1)) {
    const sent = parameters(call);
    assert.equal(sent.endpoint, admin + '/$rems-rda');
    assert.equal(sent.caseNumber, undefined);
    assert.equal(sent.patient.resource.name[0].family, 'Patient');
    assert.equal(sent.medication.resource.code.coding[0].code, '2119387');
    assert.equal(sent.pharmacy.resource.id, 'pharm0111');
  }
  const lines = logs.mock.calls.map(call => call.arguments[0]);
  assert.ok(
    lines.some(line =>
      line.startsWith('[NCPDP-FHIR] MessageID=first Outbound SCRIPT result=Denied')
    )
  );
  assert.ok(
    lines.some(line =>
      line.startsWith('[NCPDP-FHIR] MessageID=retry Outbound SCRIPT result=Approved')
    )
  );
  assert.ok(lines.every(line => !line.includes('Outbound FHIR JSON')));
});

test('uses the supplied case ID and returns SCRIPT Error for upstream technical failures', async t => {
  const scenarios = [
    { respond: async () => ({ status: 400 }), code: '900', descriptionCode: '2000' },
    { respond: async () => ({ status: 503 }), code: '600', descriptionCode: '210' },
    {
      respond: async () => {
        throw new axios.AxiosError('timeout', 'ECONNABORTED');
      },
      code: '600',
      descriptionCode: '008'
    },
    {
      respond: async () => {
        throw new axios.AxiosError('unreachable', 'ECONNREFUSED');
      },
      code: '600',
      descriptionCode: '210'
    }
  ];
  for (const scenario of scenarios) {
    await t.test(scenario.code + '/' + scenario.descriptionCode, async subtest => {
      const { upstream } = setup(subtest, scenario.respond);
      const message = parser.parse(
        await translateScriptRems(script({ caseId: 'CASE-42' }), 'REMSRequest')
      ).Message;
      const sent = parameters(upstream.mock.calls[0]);
      assert.equal(sent.caseNumber.valueString, 'CASE-42');
      assert.equal(sent.patient, undefined);
      assert.deepEqual(Object.keys(message.Body), ['Error']);
      assert.equal(message.Body.Error.Code, scenario.code);
      assert.equal(message.Body.Error.DescriptionCode, scenario.descriptionCode);
    });
  }
});
