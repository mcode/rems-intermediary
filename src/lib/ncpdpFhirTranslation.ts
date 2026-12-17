import axios from 'axios';
import { randomUUID } from 'crypto';
import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser';
import {
  Coding,
  HealthcareService,
  OperationOutcome,
  Parameters,
  ParametersParameter
} from 'fhir/r4';
import { getServiceConnection } from '../hooks/hookProxy';
import { ndcToCoding } from './ncpdpHelpers';
import container from './winston';

const logger = container.get('application');
const xmlOptions = { ignoreAttributes: false, attributeNamePrefix: '@_' };
const parser = new XMLParser({ ...xmlOptions, parseTagValue: false, processEntities: true });
const builder = new XMLBuilder({ ...xmlOptions, format: true });
const ndcSystem = 'http://hl7.org/fhir/sid/ndc';
const rxNormSystem = 'http://www.nlm.nih.gov/research/umls/rxnorm';
const demoDrugs = [
  { ndc: '50458-028-00', ndc11: '50458002800', rxNorm: '2119387' },
  { ndc: '0078-1189-20', ndc11: '00078118920', rxNorm: '2671075' }
];
const reasonCodes: Record<string, string> = {
  'patient-not-enrolled': 'EM',
  'prescriber-not-certified': 'ES',
  'pharmacy-not-certified': 'EO',
  'case-invalid': 'EC',
  'program-error': 'ER'
};
const versionAttributes = [
  'DatatypesVersion',
  'TransportVersion',
  'TransactionDomain',
  'TransactionVersion',
  'StructuresVersion',
  'ECLVersion'
];

type ScriptRequest = 'REMSInitiationRequest' | 'REMSRequest';
type Outcome = 'Open' | 'Closed' | 'Approved' | 'Denied' | 'Error';
type XmlNode = Record<string, any>;

function readText(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function redactPatient(given?: string, family?: string): string {
  if (!given && !family) return 'none';
  return (
    [given, family]
      .filter(Boolean)
      .map(name => name?.charAt(0))
      .join('.') + '.'
  );
}

function resolvePharmacyId(npi?: string, ncpdpId?: string): string {
  const lookup: Record<string, string> = JSON.parse(process.env.TRANSLATION_PHARMACY_IDS || '{}');
  const id = (npi && lookup[npi]) || (ncpdpId && lookup[ncpdpId]) || 'pharm0111';
  if (!/^[A-Za-z0-9.-]{1,64}$/.test(id)) throw new Error('Invalid configured HealthcareService.id');
  return id;
}

class ScriptTranslationError extends Error {
  constructor(readonly code: string, readonly descriptionCode: string, description: string) {
    super(description);
  }
}

function invalidRequest(description: string) {
  return new ScriptTranslationError('900', '2000', description);
}

function unavailable(description: string) {
  return new ScriptTranslationError('600', '210', description);
}

export async function translateScriptRems(rawXml: string, type: ScriptRequest): Promise<string> {
  const started = Date.now();
  let message: XmlNode = {};
  let request: XmlNode = {};
  let messageId: string | undefined;
  let inputCaseId: string | undefined;
  let outcome: Outcome = 'Error';
  let responseStatus: XmlNode = {};
  let responseCaseId: string | undefined;
  let remsPatientId: string | undefined;
  let referenceId: string | undefined;
  let reason: string | undefined;
  const dumpPayloads = process.env.TRANSLATION_LOG_PAYLOADS === 'true';
  const log = (event: string, details: string) => {
    for (const line of details.split(/\r?\n/)) {
      logger.info(`[NCPDP-FHIR] MessageID=${messageId || 'none'} ${event} ${line}`);
    }
  };
  const initiation = type === 'REMSInitiationRequest';
  const operation = initiation ? '$rems-etasu' : '$rems-rda';

  try {
    if (
      typeof rawXml !== 'string' ||
      /<!DOCTYPE/i.test(rawXml) ||
      XMLValidator.validate(rawXml) !== true
    ) {
      throw new ScriptTranslationError('900', '500', 'Invalid SCRIPT XML');
    }
    message = parser.parse(rawXml).Message ?? {};
    request = message.Body?.[type] ?? {};
    messageId = readText(message.Header?.MessageID);
    referenceId = readText(request.REMSReferenceID);
    inputCaseId = readText(request.Request?.SolicitedModel?.REMSCaseID);
    const patient = request.Patient?.HumanPatient;
    const name = patient?.Names?.Name ?? patient?.Name;
    const given = readText(name?.FirstName);
    const family = readText(name?.LastName);
    const birthDate = readText(patient?.DateOfBirth?.Date ?? patient?.DateOfBirth);
    const npi = readText(request.Pharmacy?.Identification?.NPI);
    const ncpdpId = readText(request.Pharmacy?.Identification?.NCPDPID);
    const prescribed = request.MedicationPrescribed;
    const drug = prescribed?.Product?.DrugCoded ?? prescribed?.DrugCoded;
    const ndc = readText(drug?.NDC ?? drug?.ProductCode?.Code);
    log(
      'Inbound SCRIPT',
      `type=${type} patient=${redactPatient(given, family)} NDC=${ndc || 'none'} REMSCaseID=${
        inputCaseId || 'none'
      } pharmacyNPI=${npi || 'none'}`
    );
    if (dumpPayloads) log('Inbound XML', rawXml);
    if (!messageId || !ndc || (!inputCaseId && (!given || !family || !birthDate))) {
      throw invalidRequest(
        'SCRIPT request requires MessageID, NDC, and either a case ID or patient demographics'
      );
    }
    if (birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) {
      throw invalidRequest('SCRIPT patient birth date must use YYYY-MM-DD');
    }
    if ((!initiation && !npi) || (npi && !/^\d{10}$/.test(npi))) {
      throw invalidRequest('SCRIPT pharmacy NPI must contain ten digits');
    }

    const demoDrug = demoDrugs.find(
      item => ndc === item.ndc11 || ndc === item.ndc || ndc === item.ndc.replace(/-/g, '')
    );
    const pharmacyId = resolvePharmacyId(npi, ncpdpId);
    const normalizedNdc = demoDrug?.ndc ?? ndc;
    const rxNorm: Coding | undefined = demoDrug && { system: rxNormSystem, code: demoDrug.rxNorm };
    const route =
      (await getServiceConnection(ndcToCoding(normalizedNdc), undefined)) ??
      (rxNorm && (await getServiceConnection(rxNorm, undefined)));
    const etasuUrl = route?.toEtasu;
    const endpoint = initiation ? etasuUrl : etasuUrl?.replace(/\$rems-etasu$/, '$rems-rda');
    log(
      'Mapping',
      `operation=${operation} NDC=${ndc} RxNorm=${rxNorm?.code || 'unmapped'} NCPDPID=${
        ncpdpId || 'none'
      } HealthcareService.id=${pharmacyId} admin=${endpoint || 'none'} lookup=${
        inputCaseId ? 'case ID' : 'patient and medication'
      }`
    );
    if (!endpoint?.endsWith('/' + operation))
      throw unavailable('REMS Administrator route is unavailable');

    const pharmacy: HealthcareService = { resourceType: 'HealthcareService', id: pharmacyId };
    if (npi) pharmacy.identifier = [{ system: 'http://hl7.org/fhir/sid/us-npi', value: npi }];
    const parameters: ParametersParameter[] = [{ name: 'pharmacy', resource: pharmacy }];
    if (inputCaseId) {
      parameters.push({ name: 'caseNumber', valueString: inputCaseId });
    } else {
      parameters.push(
        {
          name: 'patient',
          resource: { resourceType: 'Patient', name: [{ given: [given!], family }], birthDate }
        },
        {
          name: 'medication',
          resource: {
            resourceType: 'Medication',
            code: { coding: rxNorm ? [rxNorm] : [{ system: ndcSystem, code: normalizedNdc }] }
          }
        }
      );
    }
    if (referenceId) {
      parameters.push({
        name: 'requestIdentifier',
        valueIdentifier: { system: 'urn:infowerks:rems-reference-id', value: referenceId }
      });
    }
    const payload: Parameters = { resourceType: 'Parameters', parameter: parameters };
    log(
      'Outbound FHIR',
      `endpoint=${endpoint} parameters=${parameters.map(parameter => parameter.name).join(',')}`
    );
    if (dumpPayloads) log('Outbound FHIR JSON', JSON.stringify(payload, null, 2));

    const response = await axios.post<Parameters>(endpoint, payload, {
      headers: { 'Content-Type': 'application/fhir+json', Accept: 'application/fhir+json' },
      timeout: 10000,
      validateStatus: () => true
    });
    if (dumpPayloads) log('Inbound FHIR JSON', JSON.stringify(response.data ?? null, null, 2));
    const resultParameters =
      response.data?.resourceType === 'Parameters' && Array.isArray(response.data.parameter)
        ? response.data.parameter
        : [];
    const guidance = resultParameters.find(
      parameter => parameter.name === operation.slice(1)
    )?.resource;
    if (response.status !== 200 || guidance?.resourceType !== 'GuidanceResponse') {
      log(
        'FHIR response',
        `HTTP=${response.status} GuidanceResponse=none reasons=none REMSCaseID=none RDA=none`
      );
      if (response.status === 400)
        throw invalidRequest('REMS Administrator rejected the translated request');
      throw unavailable('REMS Administrator did not return a usable decision');
    }

    const output = guidance.contained?.find(
      (resource): resource is Parameters =>
        resource.resourceType === 'Parameters' &&
        (!guidance.outputParameters || '#' + resource.id === guidance.outputParameters.reference)
    );
    const resultFields = [...(output?.parameter ?? []), ...resultParameters];
    const value = (name: string) => resultFields.find(parameter => parameter.name === name);
    const returnedCaseId = value('case_number')?.valueString;
    remsPatientId = value('rems_patient_id')?.valueString;
    referenceId = guidance.requestIdentifier?.value ?? referenceId;
    const issues =
      guidance.contained
        ?.filter(
          (resource): resource is OperationOutcome => resource.resourceType === 'OperationOutcome'
        )
        .flatMap(resource => resource.issue) ?? [];
    const reasons = issues.map(issue => issue.details?.coding?.[0]?.code).filter(Boolean);
    const firstReason = reasons[0];
    const programError = reasons.includes('program-error');
    const authorization = guidance.identifier?.find(identifier =>
      identifier.type?.coding?.some(coding => coding.code === 'rda')
    )?.value;
    const period = value('authorizationPeriod')?.valuePeriod;
    const issueNotes = issues.map(
      issue => issue.details?.text || issue.diagnostics || issue.details?.coding?.[0]?.display
    );
    const outstanding =
      output?.parameter
        ?.filter(parameter => {
          const resource = parameter.resource;
          return (
            resource?.resourceType === 'GuidanceResponse' && resource.status === 'data-required'
          );
        })
        .map(parameter => parameter.name) ?? [];
    const note =
      [...new Set([...issueNotes, ...outstanding].filter(Boolean))].join('; ') ||
      guidance.note?.[0]?.text;
    log(
      'FHIR response',
      `HTTP=${response.status} GuidanceResponse=${guidance.status} reasons=${
        reasons.join(',') || 'none'
      } REMSCaseID=${returnedCaseId || 'none'} RDA=${authorization || 'none'}`
    );

    if (initiation && returnedCaseId && !programError && !reasons.includes('case-invalid')) {
      outcome = 'Open';
      responseCaseId = returnedCaseId;
      responseStatus = { REMSCaseID: responseCaseId, REMSNote: note };
    } else if (initiation) {
      outcome = 'Closed';
      reason = programError
        ? 'ER'
        : (firstReason && reasonCodes[firstReason]) || (inputCaseId ? 'EC' : 'EM');
      responseStatus = { ClosedReasonCode: reason, REMSNote: note };
    } else if (guidance.status === 'success') {
      if (!authorization || !period?.start || !period.end) {
        throw unavailable(
          'REMS Administrator returned approval without an authorization and validity period'
        );
      }
      outcome = 'Approved';
      responseCaseId = returnedCaseId ?? inputCaseId;
      responseStatus = {
        REMSCaseID: responseCaseId,
        REMSAuthorizationNumber: authorization,
        AuthorizationPeriod: {
          EffectiveDate: { Date: period.start },
          ExpirationDate: { Date: period.end }
        }
      };
    } else if (guidance.status === 'data-required' || guidance.status === 'failure') {
      outcome = 'Denied';
      responseCaseId = returnedCaseId;
      reason = programError ? 'ER' : (firstReason && reasonCodes[firstReason]) || 'ER';
      responseStatus = { REMSCaseID: responseCaseId, DeniedReasonCode: reason, REMSNote: note };
    } else {
      throw unavailable('REMS Administrator returned an unexpected decision status');
    }
  } catch (err) {
    const timeout =
      axios.isAxiosError(err) && (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT');
    const error =
      err instanceof ScriptTranslationError
        ? err
        : timeout
        ? new ScriptTranslationError('600', '008', 'Timed out waiting for REMS Administrator')
        : unavailable('Could not reach or process a response from REMS Administrator');
    if (!(err instanceof ScriptTranslationError)) {
      const code = axios.isAxiosError(err) ? err.code : undefined;
      log(
        'FHIR response',
        `HTTP=none GuidanceResponse=none reasons=none REMSCaseID=none RDA=none transport=${
          code || 'error'
        }`
      );
    }
    reason = `${error.code}/${error.descriptionCode}`;
    responseStatus = {
      Code: error.code,
      DescriptionCode: error.descriptionCode,
      Description: error.message
    };
  }

  const attributes = Object.fromEntries(
    versionAttributes.map(attribute => {
      const key = '@_' + attribute;
      return [key, message[key] ?? (attribute === 'TransactionDomain' ? 'SCRIPT' : '2023011')];
    })
  );
  const header = message.Header ?? {};
  const patient = request.Patient;
  if (patient?.HumanPatient) {
    const identification = patient.HumanPatient.Identification;
    if (remsPatientId)
      patient.HumanPatient.Identification = { ...identification, REMSPatientID: remsPatientId };
    else if (identification === '') delete patient.HumanPatient.Identification;
  }
  const body =
    outcome === 'Error'
      ? { Error: responseStatus }
      : {
          [initiation ? 'REMSInitiationResponse' : 'REMSResponse']: {
            REMSReferenceID: referenceId,
            Patient: patient,
            Pharmacy: request.Pharmacy,
            Prescriber: request.Prescriber,
            MedicationPrescribed: request.MedicationPrescribed,
            Response: { ResponseStatus: { [outcome]: responseStatus } }
          }
        };
  const xml = builder.build({
    Message: {
      ...attributes,
      '@_xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
      Header: {
        To: header.From,
        From: header.To,
        MessageID: randomUUID(),
        RelatesToMessageID: messageId,
        SentTime: new Date().toISOString(),
        SenderSoftware: {
          SenderSoftwareDeveloper: 'MITRE',
          SenderSoftwareProduct: 'REMS Intermediary',
          SenderSoftwareVersionRelease: '1'
        }
      },
      Body: body
    }
  });
  log(
    'Outbound SCRIPT',
    `result=${outcome} reason=${reason || 'none'} REMSCaseID=${
      responseCaseId || 'none'
    } elapsedMs=${Date.now() - started}`
  );
  if (dumpPayloads) log('Outbound XML', xml);
  return xml;
}
