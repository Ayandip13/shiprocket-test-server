import crypto from 'crypto';
import {
  DeliveryQuotation,
  INormalizedDeliveryOptionDoc,
} from '../../../models/DeliveryQuotation.js';
import { PickupAddress } from '../../../models/PickupAddress.js';
import { Product } from '../../../models/Product.js';
import { Seller } from '../../../models/Seller.js';
import { ShippingQuote } from '../../../models/ShippingQuote.js';
import { calculateParcelDetails } from '../../packing.service.js';
import { AppError } from '../../../utils/errors.js';
import { getPorterProvider, getShiprocketProvider } from '../core/logistics.registry.js';
import { geocodeAddress } from '../geo/geocoding.service.js';
import { ShiprocketQuickProvider } from '../providers/shiprocket/shiprocket-quick.provider.js';
import { classifyDeliveryService } from './delivery-classification.js';
import {
  evaluateDeliveryEligibility,
  ProviderEligibilityResult,
} from './delivery-eligibility.service.js';
import { env } from '../../../config/env.js';

export interface UnifiedQuoteGroupInput {
  sellerId: string;
  pickupAddressId: string;
  items: Array<{ productId: string; quantity: number }>;
}

export interface UnifiedDeliveryInput {
  buyerId?: string;
  deliveryAddress: {
    addressLine1: string;
    city: string;
    state?: string;
    pincode: string;
    latitude?: number | null;
    longitude?: number | null;
  };
  paymentMethod: 'PREPAID' | 'COD';
  groups: UnifiedQuoteGroupInput[];
  correlationId?: string;
}

function rankAndTagOptions(
  options: INormalizedDeliveryOptionDoc[],
  priceWeight: number,
  speedWeight: number
): INormalizedDeliveryOptionDoc[] {
  if (options.length === 0) return options;

  const prices = options.map((o) => o.estimatedChargePaise);
  const times = options.map((o) => o.estimatedTotalMinutes ?? 99999);
  const minP = Math.min(...prices);
  const maxP = Math.max(...prices);
  const minT = Math.min(...times);
  const maxT = Math.max(...times);

  let cheapestIdx = 0;
  let fastestIdx = 0;
  let bestScore = Infinity;
  let recommendedIdx = 0;

  options.forEach((opt, idx) => {
    if (opt.estimatedChargePaise < options[cheapestIdx].estimatedChargePaise) {
      cheapestIdx = idx;
    }
    const t = opt.estimatedTotalMinutes ?? 99999;
    const bestT = options[fastestIdx].estimatedTotalMinutes ?? 99999;
    if (t < bestT || (t === bestT && opt.estimatedChargePaise < options[fastestIdx].estimatedChargePaise)) {
      fastestIdx = idx;
    }

    const normP = maxP === minP ? 0 : (opt.estimatedChargePaise - minP) / (maxP - minP);
    const normT = maxT === minT ? 0 : (t - minT) / (maxT - minT);
    const score = normP * priceWeight + normT * speedWeight;
    if (score < bestScore) {
      bestScore = score;
      recommendedIdx = idx;
    }
  });

  return options.map((opt, idx) => {
    const tags: string[] = [];
    if (opt.serviceType === 'HYPERLOCAL_EXPRESS') tags.push('HYPERLOCAL_EXPRESS');
    else tags.push('STANDARD_COURIER');
    if (idx === cheapestIdx) tags.push('CHEAPEST');
    if (idx === fastestIdx) tags.push('FASTEST');
    if (idx === recommendedIdx) tags.push('RECOMMENDED');
    return { ...opt, recommendationTags: tags };
  });
}

export async function getUnifiedDeliveryOptions(input: UnifiedDeliveryInput) {
  const results = [];

  for (const group of input.groups) {
    const [pickup, seller] = await Promise.all([
      PickupAddress.findOne({ _id: group.pickupAddressId, sellerId: group.sellerId }).lean(),
      Seller.findById(group.sellerId).lean(),
    ]);

    if (!pickup || !seller) {
      throw new AppError('PICKUP_ADDRESS_NOT_ELIGIBLE', 'Seller pickup address not found', 400);
    }

    const productIds = group.items.map((i) => i.productId);
    const products = await Product.find({ _id: { $in: productIds }, isActive: true }).lean();
    const prodMap = new Map(products.map((p) => [String(p._id), p]));

    const packItems = group.items.map((i) => {
      const p = prodMap.get(i.productId);
      if (!p) throw new AppError('NOT_FOUND', `Book ${i.productId} not found`, 404);
      if (p.stock < i.quantity) {
        throw new AppError('OUT_OF_STOCK', `Insufficient stock for "${p.title}"`, 400);
      }
      return {
        quantity: i.quantity,
        unitPrice: p.price,
        packedWeightGrams: p.packedWeightGrams,
        lengthCm: p.packageLengthCm,
        breadthCm: p.packageBreadthCm,
        heightCm: p.packageHeightCm,
      };
    });

    const parcel = calculateParcelDetails(packItems);
    const sellerPrepMinutes = seller.averagePreparationMinutes ?? 30;

    // In mock mode only, automatically resolve missing coordinates via mock locality fixtures.
    // Never fabricate or mock-geocode coordinates for live Porter bookings.
    let pickupLat = pickup.latitude ?? null;
    let pickupLng = pickup.longitude ?? null;
    if ((pickupLat === null || pickupLng === null) && env.PORTER_MODE === 'mock') {
      const geoPickup = await geocodeAddress({
        addressLine1: pickup.addressLine1 || '',
        city: pickup.city || '',
        state: pickup.state || 'West Bengal',
        pincode: pickup.pincode,
      });
      if (geoPickup.found && typeof geoPickup.latitude === 'number' && typeof geoPickup.longitude === 'number') {
        pickupLat = geoPickup.latitude;
        pickupLng = geoPickup.longitude;
      }
    }

    let dropLat = input.deliveryAddress.latitude ?? null;
    let dropLng = input.deliveryAddress.longitude ?? null;
    if ((dropLat === null || dropLng === null) && env.PORTER_MODE === 'mock') {
      const geoDrop = await geocodeAddress({
        addressLine1: input.deliveryAddress.addressLine1 || '',
        city: input.deliveryAddress.city || '',
        state: input.deliveryAddress.state || 'West Bengal',
        pincode: input.deliveryAddress.pincode,
      });
      if (geoDrop.found && typeof geoDrop.latitude === 'number' && typeof geoDrop.longitude === 'number') {
        dropLat = geoDrop.latitude;
        dropLng = geoDrop.longitude;
      }
    }

    const eligibility = await evaluateDeliveryEligibility({
      pickup: {
        pincode: pickup.pincode,
        city: pickup.city,
        latitude: pickupLat,
        longitude: pickupLng,
      },
      drop: {
        pincode: input.deliveryAddress.pincode,
        city: input.deliveryAddress.city,
        latitude: dropLat,
        longitude: dropLng,
      },
      parcel: {
        weightKg: parcel.weightKg,
        lengthCm: parcel.lengthCm,
        breadthCm: parcel.breadthCm,
        heightCm: parcel.heightCm,
        declaredValue: parcel.declaredValue,
      },
      paymentMethod: input.paymentMethod,
    });

    const porterProvider = getPorterProvider();
    const shiprocketProvider = getShiprocketProvider();
    const quickProvider = new ShiprocketQuickProvider(env.SHIPROCKET_QUICK_MODE);

    const shouldQueryPorter = eligibility.porter.eligible;
    const shouldQueryShiprocket = eligibility.shiprocket.eligible;
    const shouldQueryQuick =
      env.SHIPROCKET_QUICK_ENABLED &&
      shouldQueryPorter &&
      pickupLat !== null &&
      pickupLng !== null &&
      dropLat !== null &&
      dropLng !== null;

    const [porterSettled, shiprocketSettled, quickSettled, srHyperlocalSettled] = await Promise.allSettled([
      shouldQueryPorter && pickupLat !== null && pickupLng !== null && dropLat !== null && dropLng !== null
        ? porterProvider.getQuote({
            pickup: {
              addressLine1: pickup.addressLine1,
              city: pickup.city,
              pincode: pickup.pincode,
              latitude: pickupLat,
              longitude: pickupLng,
            },
            drop: {
              addressLine1: input.deliveryAddress.addressLine1,
              city: input.deliveryAddress.city,
              pincode: input.deliveryAddress.pincode,
              latitude: dropLat,
              longitude: dropLng,
            },
            distanceKm: eligibility.distance.distanceKm ?? 5,
            estimatedTravelMinutes: eligibility.distance.estimatedTravelMinutes ?? 30,
            weightKg: parcel.weightKg,
            declaredValueInr: parcel.declaredValue,
            cod: input.paymentMethod === 'COD',
            correlationId: input.correlationId,
          })
        : Promise.resolve(null),
      shouldQueryShiprocket
        ? shiprocketProvider.getCourierOptions({
            pickupPincode: pickup.pincode,
            deliveryPincode: input.deliveryAddress.pincode,
            parcel: {
              weightKg: parcel.weightKg,
              lengthCm: parcel.lengthCm,
              breadthCm: parcel.breadthCm,
              heightCm: parcel.heightCm,
              declaredValue: parcel.declaredValue,
            },
            cod: input.paymentMethod === 'COD',
            correlationId: input.correlationId,
          })
        : Promise.resolve(null),
      shouldQueryQuick && pickupLat !== null && pickupLng !== null && dropLat !== null && dropLng !== null
        ? quickProvider.getQuotes({
            pickup: {
              addressLine1: pickup.addressLine1,
              city: pickup.city,
              pincode: pickup.pincode,
              latitude: pickupLat,
              longitude: pickupLng,
            },
            drop: {
              addressLine1: input.deliveryAddress.addressLine1,
              city: input.deliveryAddress.city,
              pincode: input.deliveryAddress.pincode,
              latitude: dropLat,
              longitude: dropLng,
            },
            distanceKm: eligibility.distance.distanceKm ?? 5,
            estimatedTravelMinutes: eligibility.distance.estimatedTravelMinutes ?? 30,
            weightKg: parcel.weightKg,
            declaredValueInr: parcel.declaredValue,
            cod: input.paymentMethod === 'COD',
            correlationId: input.correlationId,
          })
        : Promise.resolve(null),
      shouldQueryShiprocket &&
      pickupLat !== null &&
      pickupLng !== null &&
      dropLat !== null &&
      dropLng !== null &&
      'getHyperlocalCourierOptions' in shiprocketProvider
        ? (
            shiprocketProvider as unknown as {
              getHyperlocalCourierOptions: (args: Record<string, unknown>) => Promise<{
                couriers: Array<{
                  courierId: number;
                  courierName: string;
                  totalCharge: number;
                  freightCharge: number;
                  codCharge: number;
                  etdHours?: number;
                  estimatedDeliveryDays: number;
                  estimatedDeliveryDate?: string;
                  codAvailable: boolean;
                  transportMode?: string;
                  recommendationTag?: string;
                  isSimulated: boolean;
                }>;
                providerRef?: string;
              }>;
            }
          ).getHyperlocalCourierOptions({
            pickupPincode: pickup.pincode,
            deliveryPincode: input.deliveryAddress.pincode,
            pickupLatitude: pickupLat,
            pickupLongitude: pickupLng,
            deliveryLatitude: dropLat,
            deliveryLongitude: dropLng,
            parcel: {
              weightKg: parcel.weightKg,
              lengthCm: parcel.lengthCm,
              breadthCm: parcel.breadthCm,
              heightCm: parcel.heightCm,
              declaredValue: parcel.declaredValue,
            },
            cod: input.paymentMethod === 'COD',
            strategy: 'COORDINATE_HYPERLOCAL',
            correlationId: input.correlationId,
          })
        : Promise.resolve(null),
    ]);

    const normalizedOptions: INormalizedDeliveryOptionDoc[] = [];
    let finalPorterEligibility: ProviderEligibilityResult = eligibility.porter;
    let finalShiprocketEligibility: ProviderEligibilityResult = eligibility.shiprocket;
    const providerErrors: Array<{ provider: string; message: string }> = [];

    // Process Porter result
    if (porterSettled.status === 'rejected') {
      const msg = (porterSettled.reason as Error)?.message || 'Porter quotation failed';
      providerErrors.push({ provider: 'porter', message: msg });
      finalPorterEligibility = {
        ...eligibility.porter,
        eligible: false,
        reasonCode: 'PROVIDER_TEMPORARILY_UNAVAILABLE',
        explanation: msg,
      };
    } else if (porterSettled.value) {
      const pq = porterSettled.value;
      const totalMinutes = sellerPrepMinutes + pq.estimatedPickupMinutes + pq.estimatedTransitMinutes;
      const estDeliveryAt = new Date(Date.now() + totalMinutes * 60_000).toISOString();
      const estPickupAt = new Date(
        Date.now() + (sellerPrepMinutes + pq.estimatedPickupMinutes) * 60_000
      ).toISOString();

      normalizedOptions.push({
        quoteId: `PTR-${crypto.randomUUID().slice(0, 8)}`,
        provider: 'porter',
        bookingChannel: 'PORTER_DIRECT',
        serviceCategory: 'HYPERLOCAL_EXPRESS',
        serviceType: 'HYPERLOCAL_EXPRESS',
        serviceName: pq.isMock ? 'Porter Two-Wheeler (Simulated)' : 'Porter Two-Wheeler',
        courierId: null,
        vehicleType: pq.vehicleType,
        currency: 'INR',
        estimatedChargePaise: pq.estimatedChargePaise,
        freightChargePaise: pq.estimatedChargePaise,
        codChargePaise: 0,
        distanceKm: eligibility.distance.distanceKm,
        distanceSource: eligibility.distance.distanceSource,
        estimatedPickupAt: estPickupAt,
        estimatedDeliveryAt: estDeliveryAt,
        estimatedDeliveryDate: estDeliveryAt.slice(0, 10),
        estimatedTransitMinutes: pq.estimatedTransitMinutes,
        estimatedTotalMinutes: totalMinutes,
        estimatedDeliveryDays: 0,
        supportsCOD: pq.supportsCOD,
        transportMode: 'Two-Wheeler',
        recommendationTags: [],
        expiresAt: pq.expiresAt.toISOString(),
        isMock: pq.isMock,
        availabilityStatus: 'AVAILABLE',
        providerQuoteRef: pq.quoteRef,
      });
    }

    // Process Shiprocket result
    let legacyShippingQuoteId: string | null = null;
    if (shiprocketSettled.status === 'rejected') {
      const msg = (shiprocketSettled.reason as Error)?.message || 'Shiprocket quotation failed';
      providerErrors.push({ provider: 'shiprocket', message: msg });
      finalShiprocketEligibility = {
        ...eligibility.shiprocket,
        eligible: false,
        reasonCode: 'PROVIDER_TEMPORARILY_UNAVAILABLE',
        explanation: msg,
      };
    } else if (shiprocketSettled.value) {
      const sr = shiprocketSettled.value;
      const srExpiresAt = new Date(Date.now() + eligibility.policy.shiprocketQuoteTtlSeconds * 1000);

      // Save legacy ShippingQuote for full backward compatibility with Shiprocket checkout
      const legacyQuote = await ShippingQuote.create({
        buyerId: input.buyerId,
        sellerId: group.sellerId,
        pickupAddressId: group.pickupAddressId,
        pickupPincode: pickup.pincode,
        deliveryPincode: input.deliveryAddress.pincode,
        parcelDetails: {
          weightGrams: parcel.weightGrams,
          weightKg: parcel.weightKg,
          lengthCm: parcel.lengthCm,
          breadthCm: parcel.breadthCm,
          heightCm: parcel.heightCm,
          declaredValue: parcel.declaredValue,
        },
        paymentMethod: input.paymentMethod,
        availableCouriers: sr.couriers,
        expiresAt: srExpiresAt,
        mode: sr.mode,
        providerName: sr.provider,
        providerResponseRef: sr.providerRef,
      });
      legacyShippingQuoteId = String(legacyQuote._id);

      for (const c of sr.couriers) {
        const transitMins = c.etdHours ? c.etdHours * 60 : c.estimatedDeliveryDays * 24 * 60;
        const classified = classifyDeliveryService({
          provider: 'shiprocket',
          courierName: c.courierName,
          transportMode: c.transportMode,
          estimatedDeliveryDays: c.estimatedDeliveryDays,
          etdHours: c.etdHours,
          isExplicitHyperlocal: false,
        });
        normalizedOptions.push({
          quoteId: `SR-${c.courierId}-${legacyQuote._id}`,
          provider: 'shiprocket',
          bookingChannel: 'SHIPROCKET_STANDARD',
          serviceCategory: classified.serviceCategory,
          serviceType: 'STANDARD_COURIER',
          serviceName: c.courierName,
          courierId: c.courierId,
          vehicleType: null,
          currency: 'INR',
          estimatedChargePaise: Math.round(c.totalCharge * 100),
          freightChargePaise: Math.round(c.freightCharge * 100),
          codChargePaise: Math.round(c.codCharge * 100),
          distanceKm: eligibility.distance.distanceKm,
          distanceSource: eligibility.distance.distanceSource,
          estimatedPickupAt: null,
          estimatedDeliveryAt: c.estimatedDeliveryDate || null,
          estimatedDeliveryDate: c.estimatedDeliveryDate || null,
          estimatedTransitMinutes: transitMins,
          estimatedTotalMinutes: transitMins + sellerPrepMinutes,
          estimatedDeliveryDays: c.estimatedDeliveryDays,
          supportsCOD: c.codAvailable,
          transportMode: c.transportMode,
          recommendationTags: c.recommendationTag ? [c.recommendationTag] : [],
          expiresAt: srExpiresAt.toISOString(),
          isMock: c.isSimulated,
          availabilityStatus: 'AVAILABLE',
          providerQuoteRef: sr.providerRef,
        });
      }
    }

    // Process Shiprocket Quick results
    if (quickSettled.status === 'rejected') {
      const msg = (quickSettled.reason as Error)?.message || 'Shiprocket Quick quotation failed';
      providerErrors.push({ provider: 'shiprocket_quick', message: msg });
    } else if (quickSettled.value) {
      for (const q of quickSettled.value) {
        const totalMinutes = sellerPrepMinutes + q.estimatedPickupMinutes + q.estimatedTransitMinutes;
        const estDeliveryAt = new Date(Date.now() + totalMinutes * 60_000).toISOString();
        const estPickupAt = new Date(
          Date.now() + (sellerPrepMinutes + q.estimatedPickupMinutes) * 60_000
        ).toISOString();

        normalizedOptions.push({
          quoteId: `SRQ-${crypto.randomUUID().slice(0, 8)}`,
          provider: 'shiprocket_quick',
          bookingChannel: 'SHIPROCKET_QUICK',
          serviceCategory: 'HYPERLOCAL_EXPRESS',
          serviceType: 'HYPERLOCAL_EXPRESS',
          serviceName: q.isMock ? `${q.courierName} (Simulated)` : q.courierName,
          courierId: null,
          vehicleType: q.vehicleType,
          currency: 'INR',
          estimatedChargePaise: q.estimatedChargePaise,
          freightChargePaise: q.estimatedChargePaise,
          codChargePaise: 0,
          distanceKm: eligibility.distance.distanceKm,
          distanceSource: eligibility.distance.distanceSource,
          estimatedPickupAt: estPickupAt,
          estimatedDeliveryAt: estDeliveryAt,
          estimatedDeliveryDate: estDeliveryAt.slice(0, 10),
          estimatedTransitMinutes: q.estimatedTransitMinutes,
          estimatedTotalMinutes: totalMinutes,
          estimatedDeliveryDays: 0,
          supportsCOD: q.supportsCOD,
          transportMode: q.vehicleType === 'THREE_WHEELER' ? 'Three-Wheeler' : 'Two-Wheeler',
          recommendationTags: [],
          expiresAt: q.expiresAt.toISOString(),
          isMock: q.isMock,
          availabilityStatus: 'AVAILABLE',
          providerQuoteRef: q.quoteRef,
        });
      }
    }

    // Process Shiprocket Native Hyperlocal results
    if (srHyperlocalSettled.status === 'fulfilled' && srHyperlocalSettled.value) {
      const hl = srHyperlocalSettled.value;
      const hlExpiresAt = new Date(Date.now() + eligibility.policy.shiprocketQuoteTtlSeconds * 1000);
      for (const c of hl.couriers) {
        const transitMins = c.etdHours ? c.etdHours * 60 : Math.max(45, c.estimatedDeliveryDays * 24 * 60);
        normalizedOptions.push({
          quoteId: `SRHL-${c.courierId}-${crypto.randomUUID().slice(0, 6)}`,
          provider: 'shiprocket',
          bookingChannel: 'SHIPROCKET_NATIVE_HYPERLOCAL',
          serviceCategory: 'HYPERLOCAL_EXPRESS',
          serviceType: 'HYPERLOCAL_EXPRESS',
          serviceName: c.courierName,
          courierId: c.courierId,
          vehicleType: null,
          currency: 'INR',
          estimatedChargePaise: Math.round(c.totalCharge * 100),
          freightChargePaise: Math.round(c.freightCharge * 100),
          codChargePaise: Math.round(c.codCharge * 100),
          distanceKm: eligibility.distance.distanceKm,
          distanceSource: eligibility.distance.distanceSource,
          estimatedPickupAt: null,
          estimatedDeliveryAt: c.estimatedDeliveryDate || null,
          estimatedDeliveryDate: c.estimatedDeliveryDate || null,
          estimatedTransitMinutes: transitMins,
          estimatedTotalMinutes: transitMins + sellerPrepMinutes,
          estimatedDeliveryDays: c.estimatedDeliveryDays,
          supportsCOD: c.codAvailable,
          transportMode: c.transportMode || 'Hyperlocal',
          recommendationTags: c.recommendationTag ? [c.recommendationTag] : [],
          expiresAt: hlExpiresAt.toISOString(),
          isMock: c.isSimulated,
          availabilityStatus: 'AVAILABLE',
          providerQuoteRef: hl.providerRef,
        });
      }
    }

    // Apply routing mode policy (e.g., porter_only_local hides Shiprocket ONLY if Porter succeeded)
    const hasPorterOption = normalizedOptions.some((o) => o.provider === 'porter');
    let filteredOptions = normalizedOptions;
    if (
      eligibility.policy.hyperlocalRoutingMode === 'porter_only_local' &&
      hasPorterOption
    ) {
      filteredOptions = normalizedOptions.filter((o) => o.provider === 'porter');
    }

    const rankedOptions = rankAndTagOptions(
      filteredOptions,
      eligibility.policy.priceWeightInRanking,
      eligibility.policy.speedWeightInRanking
    );

    if (eligibility.policy.hyperlocalRoutingMode === 'prefer_porter') {
      rankedOptions.sort((a, b) => {
        if (a.provider === 'porter' && b.provider !== 'porter') return -1;
        if (b.provider === 'porter' && a.provider !== 'porter') return 1;
        return 0;
      });
    }

    const minExpiry =
      rankedOptions.length > 0
        ? new Date(Math.min(...rankedOptions.map((o) => new Date(o.expiresAt).getTime())))
        : new Date(Date.now() + eligibility.policy.shiprocketQuoteTtlSeconds * 1000);

    const unifiedDoc = await DeliveryQuotation.create({
      buyerId: input.buyerId,
      sellerId: group.sellerId,
      pickupAddressId: group.pickupAddressId,
      pickupFingerprint: `${pickup.pincode}:${pickup.latitude ?? ''}:${pickup.longitude ?? ''}`,
      dropFingerprint: `${input.deliveryAddress.pincode}:${input.deliveryAddress.latitude ?? ''}:${input.deliveryAddress.longitude ?? ''}`,
      packageFingerprint: `${parcel.weightGrams}:${parcel.lengthCm}x${parcel.breadthCm}x${parcel.heightCm}`,
      pickupPincode: pickup.pincode,
      deliveryPincode: input.deliveryAddress.pincode,
      distanceKm: eligibility.distance.distanceKm,
      distanceSource: eligibility.distance.distanceSource,
      paymentMethod: input.paymentMethod,
      sellerPreparationMinutes: sellerPrepMinutes,
      eligibilitySnapshot: {
        porter: finalPorterEligibility,
        shiprocket: finalShiprocketEligibility,
        routingMode: eligibility.policy.hyperlocalRoutingMode,
      },
      options: rankedOptions,
      executionModes: {
        shiprocket: env.SHIPROCKET_MODE,
        porter: env.PORTER_MODE,
        shiprocketQuick: env.SHIPROCKET_QUICK_MODE,
      },
      expiresAt: minExpiry,
    });

    results.push({
      unifiedQuoteId: String(unifiedDoc._id),
      legacyShippingQuoteId,
      sellerId: group.sellerId,
      sellerName: seller.shopName,
      sellerPreparationMinutes: sellerPrepMinutes,
      pickupAddressId: group.pickupAddressId,
      pickupCity: pickup.city,
      pickupState: pickup.state,
      pickupPincode: pickup.pincode,
      deliveryPincode: input.deliveryAddress.pincode,
      deliveryCity: input.deliveryAddress.city,
      distanceKm: eligibility.distance.distanceKm,
      distanceSource: eligibility.distance.distanceSource,
      parcelDetails: parcel,
      eligibility: {
        porter: finalPorterEligibility,
        shiprocket: finalShiprocketEligibility,
      },
      routingMode: eligibility.policy.hyperlocalRoutingMode,
      serviceable: rankedOptions.length > 0,
      options: rankedOptions,
      providerErrors,
      expiresAt: unifiedDoc.expiresAt,
    });
  }

  return results;
}

export interface AdminDirectCompareInput {
  pickupPincode: string;
  deliveryPincode: string;
  weightKg: number;
  lengthCm: number;
  breadthCm: number;
  heightCm: number;
  declaredValue: number;
  paymentMethod: 'PREPAID' | 'COD';
  pickupLatitude?: number | null;
  pickupLongitude?: number | null;
  dropLatitude?: number | null;
  dropLongitude?: number | null;
  correlationId?: string;
}

export async function compareProvidersDirect(input: AdminDirectCompareInput) {
  let pickupLat = input.pickupLatitude ?? null;
  let pickupLng = input.pickupLongitude ?? null;
  let dropLat = input.dropLatitude ?? null;
  let dropLng = input.dropLongitude ?? null;

  // In mock mode only, automatically resolve missing coordinates via locality fixtures.
  if (env.PORTER_MODE === 'mock') {
    if (pickupLat === null || pickupLng === null) {
      const geoP = await geocodeAddress({
        addressLine1: '',
        city: '',
        state: 'West Bengal',
        pincode: input.pickupPincode,
      });
      if (geoP.found && typeof geoP.latitude === 'number' && typeof geoP.longitude === 'number') {
        pickupLat = geoP.latitude;
        pickupLng = geoP.longitude;
      }
    }
    if (dropLat === null || dropLng === null) {
      const geoD = await geocodeAddress({
        addressLine1: '',
        city: '',
        state: 'West Bengal',
        pincode: input.deliveryPincode,
      });
      if (geoD.found && typeof geoD.latitude === 'number' && typeof geoD.longitude === 'number') {
        dropLat = geoD.latitude;
        dropLng = geoD.longitude;
      }
    }
  }

  const eligibility = await evaluateDeliveryEligibility({
    pickup: { pincode: input.pickupPincode, latitude: pickupLat, longitude: pickupLng },
    drop: { pincode: input.deliveryPincode, latitude: dropLat, longitude: dropLng },
    parcel: {
      weightKg: input.weightKg,
      lengthCm: input.lengthCm,
      breadthCm: input.breadthCm,
      heightCm: input.heightCm,
      declaredValue: input.declaredValue,
    },
    paymentMethod: input.paymentMethod,
  });

  const porterProvider = getPorterProvider();
  const shiprocketProvider = getShiprocketProvider();
  const quickProvider = new ShiprocketQuickProvider(env.SHIPROCKET_QUICK_MODE);

  const canQueryQuick =
    env.SHIPROCKET_QUICK_ENABLED &&
    eligibility.porter.eligible &&
    pickupLat !== null &&
    pickupLng !== null &&
    dropLat !== null &&
    dropLng !== null;

  const canQueryNativeHyperlocal =
    env.SHIPROCKET_HYPERLOCAL_ENABLED &&
    eligibility.shiprocket.eligible &&
    pickupLat !== null &&
    pickupLng !== null &&
    dropLat !== null &&
    dropLng !== null &&
    (eligibility.distance.distanceKm === null ||
      eligibility.distance.distanceKm <= eligibility.policy.hyperlocalMaxDistanceKm);

  const [porterSettled, shiprocketSettled, quickSettled, srHyperlocalSettled] =
    await Promise.allSettled([
      eligibility.porter.eligible &&
      pickupLat !== null &&
      pickupLng !== null &&
      dropLat !== null &&
      dropLng !== null
        ? porterProvider.getQuote({
            pickup: {
              addressLine1: `PIN ${input.pickupPincode}`,
              city: 'Pickup Locality',
              pincode: input.pickupPincode,
              latitude: pickupLat,
              longitude: pickupLng,
            },
            drop: {
              addressLine1: `PIN ${input.deliveryPincode}`,
              city: 'Drop Locality',
              pincode: input.deliveryPincode,
              latitude: dropLat,
              longitude: dropLng,
            },
            distanceKm: eligibility.distance.distanceKm ?? 0,
            estimatedTravelMinutes: eligibility.distance.estimatedTravelMinutes ?? 20,
            weightKg: input.weightKg,
            declaredValueInr: input.declaredValue,
            cod: input.paymentMethod === 'COD',
            correlationId: input.correlationId,
          })
        : Promise.resolve(null),
      env.SHIPROCKET_STANDARD_ENABLED && eligibility.shiprocket.eligible
        ? shiprocketProvider.getCourierOptions({
            pickupPincode: input.pickupPincode,
            deliveryPincode: input.deliveryPincode,
            parcel: {
              weightKg: input.weightKg,
              lengthCm: input.lengthCm,
              breadthCm: input.breadthCm,
              heightCm: input.heightCm,
              declaredValue: input.declaredValue,
            },
            cod: input.paymentMethod === 'COD',
            correlationId: input.correlationId,
          })
        : Promise.resolve(null),
      canQueryQuick
        ? quickProvider.getQuotes({
            pickup: {
              addressLine1: `PIN ${input.pickupPincode}`,
              city: 'Pickup Locality',
              pincode: input.pickupPincode,
              latitude: pickupLat!,
              longitude: pickupLng!,
            },
            drop: {
              addressLine1: `PIN ${input.deliveryPincode}`,
              city: 'Drop Locality',
              pincode: input.deliveryPincode,
              latitude: dropLat!,
              longitude: dropLng!,
            },
            distanceKm: eligibility.distance.distanceKm ?? 0,
            estimatedTravelMinutes: eligibility.distance.estimatedTravelMinutes ?? 20,
            weightKg: input.weightKg,
            declaredValueInr: input.declaredValue,
            cod: input.paymentMethod === 'COD',
            correlationId: input.correlationId,
          })
        : Promise.resolve(null),
      canQueryNativeHyperlocal && 'getHyperlocalCourierOptions' in shiprocketProvider
        ? (
            shiprocketProvider as {
              getHyperlocalCourierOptions: (arg: unknown) => Promise<{ couriers: Array<{ courierId: number; courierName: string; freightCharge: number; codCharge: number; totalCharge: number; estimatedDeliveryDays: number; estimatedDeliveryDate: string; etdHours?: number; codAvailable: boolean; transportMode: string; isSimulated: boolean }>; providerRef?: string }>;
            }
          ).getHyperlocalCourierOptions({
            pickupPincode: input.pickupPincode,
            deliveryPincode: input.deliveryPincode,
            pickupCoords: { latitude: pickupLat!, longitude: pickupLng! },
            dropCoords: { latitude: dropLat!, longitude: dropLng! },
            parcel: {
              weightKg: input.weightKg,
              lengthCm: input.lengthCm,
              breadthCm: input.breadthCm,
              heightCm: input.heightCm,
              declaredValue: input.declaredValue,
            },
            cod: input.paymentMethod === 'COD',
            strategy: 'coordinate_hyperlocal',
            correlationId: input.correlationId,
          })
        : Promise.resolve(null),
    ]);

  const options: Array<
    INormalizedDeliveryOptionDoc & {
      executionMode: string;
      bookingChannel: string;
      serviceCategory: string;
    }
  > = [];
  let finalPorterElig = eligibility.porter;
  let finalSrElig = eligibility.shiprocket;
  const providerErrors: Array<{ provider: string; message: string }> = [];
  const sellerPrepMinutes = 30;
  const seenKeys = new Set<string>();

  if (porterSettled.status === 'rejected') {
    const msg = (porterSettled.reason as Error)?.message || 'Porter quotation failed';
    providerErrors.push({ provider: 'porter', message: msg });
    finalPorterElig = {
      ...eligibility.porter,
      eligible: false,
      reasonCode: 'PROVIDER_TEMPORARILY_UNAVAILABLE',
      explanation: msg,
    };
  } else if (porterSettled.value) {
    const pq = porterSettled.value;
    const totalMinutes = sellerPrepMinutes + pq.estimatedPickupMinutes + pq.estimatedTransitMinutes;
    const estDeliveryAt = new Date(Date.now() + totalMinutes * 60_000).toISOString();
    const cls = classifyDeliveryService({
      provider: 'porter',
      transportMode: 'Two-Wheeler',
      isExplicitHyperlocal: true,
    });
    options.push({
      quoteId: `PTR-CMP-${Date.now().toString().slice(-6)}`,
      provider: 'porter',
      bookingChannel: 'PORTER_DIRECT',
      serviceCategory: cls.serviceCategory,
      serviceType: 'HYPERLOCAL_EXPRESS',
      serviceName: pq.isMock ? 'Porter Two-Wheeler (Simulated)' : 'Porter Two-Wheeler',
      courierId: null,
      vehicleType: pq.vehicleType,
      currency: 'INR',
      estimatedChargePaise: pq.estimatedChargePaise,
      freightChargePaise: pq.estimatedChargePaise,
      codChargePaise: 0,
      distanceKm: eligibility.distance.distanceKm,
      distanceSource: eligibility.distance.distanceSource,
      estimatedPickupAt: null,
      estimatedDeliveryAt: estDeliveryAt,
      estimatedDeliveryDate: estDeliveryAt.slice(0, 10),
      estimatedTransitMinutes: pq.estimatedTransitMinutes,
      estimatedTotalMinutes: totalMinutes,
      estimatedDeliveryDays: 0,
      supportsCOD: pq.supportsCOD,
      transportMode: 'Two-Wheeler',
      recommendationTags: ['HYPERLOCAL_EXPRESS'],
      expiresAt: pq.expiresAt.toISOString(),
      isMock: pq.isMock,
      availabilityStatus: 'AVAILABLE',
      providerQuoteRef: pq.quoteRef,
      executionMode: env.PORTER_MODE,
    });
  }

  // Shiprocket Quick options (distinct bookingChannel: SHIPROCKET_QUICK)
  if (quickSettled.status === 'rejected') {
    const msg = (quickSettled.reason as Error)?.message || 'Shiprocket Quick quotation failed';
    providerErrors.push({ provider: 'shiprocket_quick', message: msg });
  } else if (quickSettled.value) {
    for (const qOpt of quickSettled.value) {
      const totalMinutes = sellerPrepMinutes + qOpt.estimatedPickupMinutes + qOpt.estimatedTransitMinutes;
      const estDeliveryAt = new Date(Date.now() + totalMinutes * 60_000).toISOString();
      const key = `SHIPROCKET_QUICK:${qOpt.courierName}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      options.push({
        quoteId: qOpt.quoteRef,
        provider: 'porter', // uses hyperlocal type in schema; bookingChannel distinguishes SHIPROCKET_QUICK
        bookingChannel: 'SHIPROCKET_QUICK',
        serviceCategory: 'HYPERLOCAL_EXPRESS',
        serviceType: 'HYPERLOCAL_EXPRESS',
        serviceName: qOpt.courierName,
        courierId: null,
        vehicleType: qOpt.vehicleType,
        currency: 'INR',
        estimatedChargePaise: qOpt.estimatedChargePaise,
        freightChargePaise: qOpt.estimatedChargePaise,
        codChargePaise: 0,
        distanceKm: eligibility.distance.distanceKm,
        distanceSource: eligibility.distance.distanceSource,
        estimatedPickupAt: null,
        estimatedDeliveryAt: estDeliveryAt,
        estimatedDeliveryDate: estDeliveryAt.slice(0, 10),
        estimatedTransitMinutes: qOpt.estimatedTransitMinutes,
        estimatedTotalMinutes: totalMinutes,
        estimatedDeliveryDays: 0,
        supportsCOD: qOpt.supportsCOD,
        transportMode: 'Two-Wheeler',
        recommendationTags: ['HYPERLOCAL_EXPRESS'],
        expiresAt: qOpt.expiresAt.toISOString(),
        isMock: qOpt.isMock,
        availabilityStatus: 'AVAILABLE',
        providerQuoteRef: qOpt.quoteRef,
        executionMode: env.SHIPROCKET_QUICK_MODE,
      });
    }
  }

  // Native Shiprocket Hyperlocal options
  if (srHyperlocalSettled.status === 'rejected') {
    const msg =
      (srHyperlocalSettled.reason as Error)?.message || 'Shiprocket native hyperlocal check failed';
    providerErrors.push({ provider: 'shiprocket_hyperlocal', message: msg });
  } else if (srHyperlocalSettled.value) {
    for (const c of srHyperlocalSettled.value.couriers) {
      const key = `SHIPROCKET_NATIVE_HYPERLOCAL:${c.courierId}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const transitMins = c.etdHours ? c.etdHours * 60 : Math.max(60, c.estimatedDeliveryDays * 24 * 60);
      options.push({
        quoteId: `SR-HL-${c.courierId}`,
        provider: 'shiprocket',
        bookingChannel: 'SHIPROCKET_NATIVE_HYPERLOCAL',
        serviceCategory: 'HYPERLOCAL_EXPRESS',
        serviceType: 'HYPERLOCAL_EXPRESS',
        serviceName: c.courierName,
        courierId: c.courierId,
        vehicleType: null,
        currency: 'INR',
        estimatedChargePaise: Math.round(c.totalCharge * 100),
        freightChargePaise: Math.round(c.freightCharge * 100),
        codChargePaise: Math.round(c.codCharge * 100),
        distanceKm: eligibility.distance.distanceKm,
        distanceSource: eligibility.distance.distanceSource,
        estimatedPickupAt: null,
        estimatedDeliveryAt: c.estimatedDeliveryDate || null,
        estimatedDeliveryDate: c.estimatedDeliveryDate || null,
        estimatedTransitMinutes: transitMins,
        estimatedTotalMinutes: transitMins + sellerPrepMinutes,
        estimatedDeliveryDays: c.estimatedDeliveryDays,
        supportsCOD: c.codAvailable,
        transportMode: c.transportMode,
        recommendationTags: ['HYPERLOCAL_EXPRESS'],
        expiresAt: new Date(Date.now() + eligibility.policy.shiprocketQuoteTtlSeconds * 1000).toISOString(),
        isMock: c.isSimulated,
        availabilityStatus: 'AVAILABLE',
        providerQuoteRef: srHyperlocalSettled.value.providerRef,
        executionMode: env.SHIPROCKET_HYPERLOCAL_MODE,
      });
    }
  }

  if (shiprocketSettled.status === 'rejected') {
    const msg = (shiprocketSettled.reason as Error)?.message || 'Shiprocket quotation failed';
    providerErrors.push({ provider: 'shiprocket', message: msg });
    finalSrElig = {
      ...eligibility.shiprocket,
      eligible: false,
      reasonCode: 'PROVIDER_TEMPORARILY_UNAVAILABLE',
      explanation: msg,
    };
  } else if (shiprocketSettled.value) {
    const sr = shiprocketSettled.value;
    for (const c of sr.couriers) {
      const key = `SHIPROCKET_STANDARD:${c.courierId}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const cls = classifyDeliveryService({
        provider: 'shiprocket',
        transportMode: c.transportMode,
        courierName: c.courierName,
        estimatedDeliveryDays: c.estimatedDeliveryDays,
        etdHours: c.etdHours,
      });
      const transitMins = c.etdHours ? c.etdHours * 60 : c.estimatedDeliveryDays * 24 * 60;
      options.push({
        quoteId: `SR-${c.courierId}`,
        provider: 'shiprocket',
        bookingChannel: 'SHIPROCKET_STANDARD',
        serviceCategory: cls.serviceCategory,
        serviceType: 'STANDARD_COURIER',
        serviceName: c.courierName,
        courierId: c.courierId,
        vehicleType: null,
        currency: 'INR',
        estimatedChargePaise: Math.round(c.totalCharge * 100),
        freightChargePaise: Math.round(c.freightCharge * 100),
        codChargePaise: Math.round(c.codCharge * 100),
        distanceKm: eligibility.distance.distanceKm,
        distanceSource: eligibility.distance.distanceSource,
        estimatedPickupAt: null,
        estimatedDeliveryAt: c.estimatedDeliveryDate || null,
        estimatedDeliveryDate: c.estimatedDeliveryDate || null,
        estimatedTransitMinutes: transitMins,
        estimatedTotalMinutes: transitMins + sellerPrepMinutes,
        estimatedDeliveryDays: c.estimatedDeliveryDays,
        supportsCOD: c.codAvailable,
        transportMode: c.transportMode,
        recommendationTags: c.recommendationTag ? [c.recommendationTag] : [cls.serviceCategory],
        expiresAt: new Date(Date.now() + eligibility.policy.shiprocketQuoteTtlSeconds * 1000).toISOString(),
        isMock: c.isSimulated,
        availabilityStatus: 'AVAILABLE',
        providerQuoteRef: sr.providerRef,
        executionMode: env.SHIPROCKET_MODE,
      });
    }
  }

  return {
    pickupPincode: input.pickupPincode,
    deliveryPincode: input.deliveryPincode,
    distanceKm: eligibility.distance.distanceKm,
    straightLineKm: eligibility.distance.straightLineKm,
    distanceSource: eligibility.distance.distanceSource,
    hyperlocalMaxDistanceKm: eligibility.policy.hyperlocalMaxDistanceKm,
    routingMode: eligibility.policy.hyperlocalRoutingMode,
    executionModes: {
      porter: env.PORTER_MODE,
      shiprocket: env.SHIPROCKET_MODE,
    },
    eligibility: {
      porter: finalPorterElig,
      shiprocket: finalSrElig,
    },
    serviceable: options.length > 0,
    options,
    providerErrors,
  };
}

