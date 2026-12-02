import { Bundle, Coding, FhirResource, Medication, MedicationRequest } from 'fhir/r4';
import Card, { Link } from '../cards/Card';
import {
  Hook,
  SupportedHooks,
  TypedRequestBody,
  TypedResponseBody
} from '../rems-cds-hooks/resources/HookTypes';
import config from '../config';
import axios, { AxiosRequestConfig } from 'axios';
import { ServicePrefetch } from '../rems-cds-hooks/resources/CdsService';
import { hydrate } from '../rems-cds-hooks/prefetch/PrefetchHydrator';
import { getServiceConnection } from './hookProxy';
import { HookSession } from '../lib/schemas/HookSession';
import * as env from 'env-var';

export interface CardRule {
  links: Link[];
  summary?: string;
  stakeholderType?: string;
  cardDetails?: string;
}
const source = {
  label: 'MCODE REMS Intermediary Prototype',
  url: new URL('https://github.com/mcode/rems-intermediary')
};

export function buildErrorCard(reason: string) {
  const errorCard = new Card('Bad Request', reason, source, 'warning');
  const cards = {
    cards: [errorCard.card]
  };
  return cards;
}

function prioritizeNdc(codings: Coding[] | undefined) {
  const isNdc = (coding: Coding) => (coding.system?.toLowerCase().endsWith('/ndc') ? 1 : 0);
  return codings && [...codings].sort((first, second) => isNdc(second) - isNdc(first));
}

export async function getDrugCodesFromMedicationRequest(
  medicationRequest: MedicationRequest,
  req?: TypedRequestBody
) {
  if (medicationRequest?.medicationCodeableConcept) {
    return prioritizeNdc(medicationRequest.medicationCodeableConcept.coding);
  }

  const reference = medicationRequest?.medicationReference?.reference;
  if (!reference) return null;

  const contained = medicationRequest.contained?.find(
    (resource): resource is Medication =>
      resource.resourceType === 'Medication' &&
      !!resource.id &&
      (reference === `#${resource.id}` || reference === `Medication/${resource.id}`)
  );
  if (contained) return prioritizeNdc(contained.code?.coding);
  if (reference.startsWith('#') || !req) return null;

  const hook: Hook = req.body;
  const fhirBase = hook.fhirServer?.toString().replace(/\/+$/, '');
  const relativeReference =
    fhirBase && reference.startsWith(`${fhirBase}/`)
      ? reference.slice(fhirBase.length + 1)
      : reference;

  const isReferencedMedication = (
    resource?: FhirResource,
    fullUrl?: string
  ): resource is Medication =>
    resource?.resourceType === 'Medication' &&
    (fullUrl === reference || (!!resource.id && relativeReference === `Medication/${resource.id}`));

  const findInBundle = (bundle: Bundle) => {
    for (const { resource, fullUrl } of bundle.entry ?? []) {
      if (isReferencedMedication(resource, fullUrl)) return resource;
    }
  };

  for (const resource of Object.values(hook.prefetch ?? {})) {
    if (isReferencedMedication(resource)) return prioritizeNdc(resource.code?.coding);
    if (resource?.resourceType !== 'Bundle') continue;
    const medication = findInBundle(resource);
    if (medication) return prioritizeNdc(medication.code?.coding);
  }

  const draftOrders = hook.context?.draftOrders;
  if (
    draftOrders &&
    typeof draftOrders === 'object' &&
    'resourceType' in draftOrders &&
    draftOrders.resourceType === 'Bundle'
  ) {
    const medication = findInBundle(draftOrders);
    if (medication) return prioritizeNdc(medication.code?.coding);
  }

  // Use only Medication read paths on the hook's FHIR server with its bearer token.
  if (
    fhirBase &&
    hook.fhirAuthorization?.access_token &&
    /^Medication\/(?!\.{1,2}$)[A-Za-z0-9.-]{1,64}$/.test(relativeReference)
  ) {
    try {
      const medication = await getFhirResource(relativeReference, req, {
        timeout: 5000,
        maxRedirects: 0
      });
      if (isReferencedMedication(medication)) {
        // The REMS Admin receives prefetch without the original EHR authorization.
        hook.prefetch = { ...hook.prefetch, [reference]: medication };
        return prioritizeNdc(medication.code?.coding);
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function getFhirResource(
  token: string,
  req: TypedRequestBody,
  requestOptions?: Pick<AxiosRequestConfig, 'timeout' | 'maxRedirects'>
) {
  const fhirBase = req.body.fhirServer?.toString().replace(/\/+$/, '');
  const ehrUrl = `${fhirBase}/${token}`;
  const access_token = req.body.fhirAuthorization?.access_token;
  const options = {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${access_token}`
    },
    ...requestOptions
  };
  const response = axios(ehrUrl, options);
  return response.then(e => {
    return e.data;
  });
}

const createErrorCard = (summary: string) => {
  return {
    cards: [
      {
        summary: summary,
        indicator: 'warning',
        source: {
          label: 'REMS Intermediary',
          url: config.server.backendApiBase
        }
      }
    ]
  };
};

// handles all hooks, any supported hook should pass through this function
export async function handleHook(
  req: TypedRequestBody,
  res: TypedResponseBody,
  hookPrefetch: ServicePrefetch,
  contextRequest: FhirResource | undefined
) {
  const hookType = req?.body?.hook;

  if (contextRequest && contextRequest.resourceType === 'MedicationRequest') {
    const forwardData = async (hook: Hook, url: string) => {
      // Store original EHR details before modifying the hook
      const originalFhirServer = hook.fhirServer?.toString();

      try {
        // Create and save HookSession to MongoDB
        const session = await HookSession.createFromHook(hook);

        console.log('\n Created HookSession in MongoDB:');
        console.log(`   Session ID: ${session._id}`);
        console.log(`   Patient: ${session.patientId}`);
        console.log(`   Hook Instance: ${session.hookInstance}`);
        console.log(`   EHR FHIR Server: ${session.ehrFhirServer}`);
        console.log(
          `   Authorization stored: ${session.ehrAuthorization?.access_token ? 'Yes' : 'No'}`
        );

        // Get intermediary's FHIR base URL from environment
        const intermediaryFhirUrl =
          env.get('INTERMEDIARY_FHIR_URL').asString() ||
          config.server.backendApiBase ||
          `http://localhost:${config.server.port}`;

        // Override the fhirServer URL to point to intermediary
        hook.fhirServer = new URL(intermediaryFhirUrl);

        // Remove authorization before forwarding to REMS Admin
        delete hook.fhirAuthorization;

        console.log('\n Forwarding CDS Hook to REMS Admin:');
        console.log(`   Original EHR: ${originalFhirServer}`);
        console.log(`   Overridden to: ${hook.fhirServer}`);
        console.log(`   REMS Admin will POST Communications to: ${hook.fhirServer}Communication\n`);

        const options = {
          method: 'POST',
          data: hook,
          timeout: 5000
        };

        const response = await axios(url, options);
        res.json(response.data);
      } catch (err: any) {
        console.error(' Error in forwardData:', err.message);
        console.error(err.stack);
        res.json({ cards: [] }); // Return fallback response
      }
    };

    const drugCodes = await getDrugCodesFromMedicationRequest(contextRequest, req);
    if (drugCodes) {
      let found = false;

      for (let i = 0; i < (drugCodes?.length ? drugCodes?.length : 0); i++) {
        const drugCode = drugCodes?.[i];
        console.log('  Processing drugCode: ' + JSON.stringify(drugCode));

        if (drugCode) {
          const hook: Hook = req.body;
          const serviceConnection = await getServiceConnection(
            drugCode,
            hook.fhirServer?.toString()
          );
          if (serviceConnection) {
            const url = serviceConnection.to + hook.hook;
            console.log('REMS Admin hook URL: ' + url);
            if (hook.fhirServer && hook.fhirAuthorization?.access_token) {
              hook.prefetch = await hydrate(
                async (token, prefetchRequest) => {
                  try {
                    return await getFhirResource(token, prefetchRequest, { timeout: 5000 });
                  } catch {
                    console.warn('Could not hydrate a missing order-hook prefetch resource');
                    return undefined;
                  }
                },
                hookPrefetch,
                hook
              );
            }
            await forwardData(hook, url);

            found = true;
            // if medication found and works, do not continue through medications
            break;
          }
        }
      }

      if (!found) {
        // unsupported drug code, send back empty card list
        res.json({ cards: [] });
      }
    } else {
      // drug code could not be extracted
      res.json(createErrorCard('Could not extract drug codes from request'));
    }
  } else {
    if (hookType === SupportedHooks.ORDER_SELECT || hookType === SupportedHooks.ORDER_SIGN) {
      // context request is not a medicationRequest
      res.json(createErrorCard('No Medication Request found in hook'));
    } else if (
      hookType === SupportedHooks.PATIENT_VIEW ||
      hookType === SupportedHooks.ENCOUNTER_START
    ) {
      // complete the prefetch
      const hook: Hook = req.body;

      if (hook.fhirAuthorization && hook.fhirServer && hook.fhirAuthorization.access_token) {
        hydrate(getFhirResource, hookPrefetch, hook).then(async hydratedPrefetch => {
          if (hydratedPrefetch) {
            hook.prefetch = hydratedPrefetch;
          }
          await processMedications(hook);
        });
      } else {
        await processMedications(hook);
      }
    } else {
      res.json(createErrorCard('Unsupported hook type: ' + hookType));
    }
  }

  async function processMedications(hook: Hook) {
    if (hook && hook.prefetch && hook.prefetch.medicationRequests?.resourceType === 'Bundle') {
      const medicationRequests = hook?.prefetch?.medicationRequests;

      // loop through the prefetch medications
      if (medicationRequests.entry) {
        let medReqCount = medicationRequests?.entry.length;
        if (medReqCount <= 0) {
          res.json({ cards: [] });
          return;
        }

        const urlList: string[] = [];
        medicationRequests?.entry.forEach(async bundleEntry => {
          if (bundleEntry?.resource?.resourceType == 'MedicationRequest') {
            const drugCodes = await getDrugCodesFromMedicationRequest(bundleEntry.resource, req);
            if (drugCodes) {
              for (let i = 0; i < (drugCodes?.length ? drugCodes?.length : 0); i++) {
                const drugCode = drugCodes?.[i];
                if (drugCode) {
                  console.log('    medication: ' + drugCode?.display);
                  const serviceConnection = await getServiceConnection(
                    drugCode,
                    hook.fhirServer?.toString()
                  );
                  if (serviceConnection) {
                    const url = serviceConnection.to + hook.hook;
                    urlList.push(url);
                    // if medication found and works, do not continue through medications
                    break;
                  }
                }
              }
            }
          }

          medReqCount--;
          if (medReqCount <= 0) {
            let cards: Card[] = [];
            const uniqueUrls = [...new Set(urlList)];
            let urlCount = uniqueUrls.length;
            if (urlCount <= 0) {
              res.json({ cards: [] });
              return;
            }
            uniqueUrls.forEach(async (url: string) => {
              // Store original before modification
              const originalFhirServer = hook.fhirServer?.toString();

              try {
                // Create and save HookSession to MongoDB
                const session = await HookSession.createFromHook(hook);

                console.log(`\n Created HookSession in MongoDB (${hookType}):`);
                console.log(`   Session ID: ${session._id}`);
                console.log(`   Patient: ${session.patientId}`);

                // Get intermediary's FHIR base URL
                const intermediaryFhirUrl =
                  env.get('INTERMEDIARY_FHIR_URL').asString() ||
                  config.server.backendApiBase ||
                  `http://localhost:${config.server.port}`;

                // Override fhirServer to point to intermediary
                hook.fhirServer = new URL(intermediaryFhirUrl);

                // Remove authorization
                delete hook.fhirAuthorization;

                console.log(`   Original EHR: ${originalFhirServer}`);
                console.log(`   Overridden to: ${hook.fhirServer}\n`);

                const options = {
                  method: 'POST',
                  data: hook
                };

                const response = await axios(url, options);
                cards = [...cards, ...response.data.cards];

                urlCount--;
                if (urlCount <= 0) {
                  // return the final list of cards
                  res.json({ cards });
                }
              } catch (error: any) {
                console.error(' Error in processMedications:', error.message);
                urlCount--;
                if (urlCount <= 0) {
                  res.json({ cards });
                }
              }
            });
          }
        });
      } else {
        res.json({ cards: [] });
      }
    } else {
      res.json(createErrorCard('No MedicationRequests in ' + hookType + ' hook'));
    }
  }
}
