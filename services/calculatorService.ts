
import { Level, Region, PricingResult, ArticleType, MasterCategory, ReverseLogisticsMode, Marketplace, Brand, ManualRateCard, ManualRateRule, BusinessBuffers, MarginType } from '../types';
import { 
  PLATFORM_LOGISTICS_FEES, 
  REVERSE_LOGISTICS_FEES, 
  GST_RATE, 
  PRODUCT_GST_RATE,
  TCS_RATE_VAL,
  TDS_RATE_VAL,
  BRAND_FIXED_FEE_SLABS,
  BRAND_COMMISSION_SLABS,
  ARTICLE_SPECIFICATIONS,
  FREE_ITEMS_COMMISSION_SLABS
} from '../constants';

export const calculateBaseCost = (
  tp: number,
  brand: Brand,
  articleType: ArticleType,
  buffers: BusinessBuffers
): number => {
  // 1. Get Fixed Fee
  const brandConfig = BRAND_FIXED_FEE_SLABS[brand] || BRAND_FIXED_FEE_SLABS.default;
  const slabs = brandConfig[articleType] || brandConfig.ALL || BRAND_FIXED_FEE_SLABS.default.ALL;
  const slab = slabs.find(s => tp >= s.lower && tp < s.upper) || (tp >= slabs[slabs.length-1].lower ? slabs[slabs.length-1] : slabs[0]);
  const fixedFee = slab?.fee || 0;

  return tp + fixedFee;
};

export const calculateTargetFromTP = (
  tp: number,
  brand: Brand,
  articleType: ArticleType,
  buffers: BusinessBuffers
): number => {
  // Since fixed fee depends on the resulting target (AISP), we try to find a stable target.
  // We sort fees descending to be safe, though usually any tier transition is handled.
  const brandConfig = BRAND_FIXED_FEE_SLABS[brand] || BRAND_FIXED_FEE_SLABS.default;
  const slabs = brandConfig[articleType] || brandConfig.ALL || BRAND_FIXED_FEE_SLABS.default.ALL;
  const possibleFees = Array.from(new Set(slabs.map(s => s.fee))).sort((a, b) => b - a);

  let finalTarget = 0;
  let foundStable = false;

  for (const fee of possibleFees) {
    let candidate = 0;
    if (buffers.marginType === MarginType.PERCENT) {
      candidate = (tp + fee) * (1 + buffers.marginAdjustment / 100);
    } else {
      candidate = tp + fee + buffers.marginAdjustment;
    }

    // Verify if this candidate target's fee matches the fee we used
    if (getFixedFee(candidate, articleType, brand) === fee) {
      finalTarget = candidate;
      foundStable = true;
      break;
    }
    finalTarget = candidate; // Fallback to last tried
  }

  return finalTarget;
};

const getCommissionRate = (price: number, articleType: ArticleType, brand: Brand): number => {
  const spec = ARTICLE_SPECIFICATIONS[articleType];
  if (spec.category === MasterCategory.FREE_ITEMS) {
    const slab = FREE_ITEMS_COMMISSION_SLABS.find(s => price >= s.lower && price <= s.upper) || FREE_ITEMS_COMMISSION_SLABS[0];
    return slab.rate;
  }

  const brandRules = BRAND_COMMISSION_SLABS[brand] || BRAND_COMMISSION_SLABS.default;
  const articleRules = brandRules[articleType] || brandRules.ALL || BRAND_COMMISSION_SLABS.default.ALL;
  
  const slab = articleRules.find(s => price >= s.lower && price < s.upper) || articleRules[articleRules.length - 1];
  return slab.rate;
};

const getFixedFee = (aisp: number, articleType: ArticleType, brand: Brand): number => {
  const brandRules = BRAND_FIXED_FEE_SLABS[brand] || BRAND_FIXED_FEE_SLABS.default;
  const articleRules = brandRules[articleType] || brandRules.ALL || BRAND_FIXED_FEE_SLABS.default.ALL;
  
  const slab = articleRules.find(s => aisp >= s.lower && aisp < s.upper) || articleRules[articleRules.length - 1];
  return slab.fee;
};

const findManualRule = (rules: ManualRateRule[], aisp: number, articleType: ArticleType, level: Level): ManualRateRule | undefined => {
  const sorted = [...rules].sort((a, b) => {
    let scoreA = 0;
    if (a.articleType !== 'ALL') scoreA += 10;
    if (a.level !== 'ALL') scoreA += 5;
    let scoreB = 0;
    if (b.articleType !== 'ALL') scoreB += 10;
    if (b.level !== 'ALL') scoreB += 5;
    return scoreB - scoreA;
  });

  return sorted.find(r => {
    const articleMatch = r.articleType === 'ALL' || r.articleType === articleType;
    const levelMatch = r.level === 'ALL' || r.level === level;
    const priceMatch = aisp >= r.minPrice && aisp < r.maxPrice;
    return articleMatch && levelMatch && priceMatch;
  });
};

export const calculateBreakdown = (
  aisp: number, 
  level: Level,
  articleType: ArticleType,
  isReverseLogistics: boolean,
  reverseRegion: Region,
  reverseMode: ReverseLogisticsMode = ReverseLogisticsMode.FIXED,
  reversePercent: number = 0,
  marketplace: Marketplace = Marketplace.MYNTRA,
  brand: Brand = Brand.BELLSTONE,
  manualRateCard?: ManualRateCard
): PricingResult => {
  let gtaFee = 0;
  let commissionRate = 0;
  let fixedFee = 0;

  const rule = manualRateCard?.enabled && marketplace === Marketplace.MYNTRA 
    ? findManualRule(manualRateCard.rules, aisp, articleType, level)
    : undefined;

  if (rule) {
    gtaFee = rule.gtaFee;
    commissionRate = rule.commissionPercent;
    fixedFee = rule.fixedFee;
  } else {
    const gtaFees = PLATFORM_LOGISTICS_FEES[level];
    const LOGISTICS_SLABS = [ { min: 0, max: 299 }, { min: 300, max: 499 }, { min: 500, max: 999 }, { min: 1000, max: 1999 }, { min: 2000, max: Infinity } ];
    
    // Determine logistics fee based on CP (Customer Price)
    // We try each slab candidate
    gtaFee = gtaFees[1]; 
    for (let i = 0; i < LOGISTICS_SLABS.length; i++) {
      const feeCandidate = gtaFees[i + 1]; 
      const range = LOGISTICS_SLABS[i];
      const potentialCP = aisp + feeCandidate;
      if (potentialCP >= range.min - 0.0001 && potentialCP < range.max + 0.9999) {
        gtaFee = feeCandidate;
        break;
      }
    }
    const tempCP = aisp + gtaFee;
    commissionRate = getCommissionRate(tempCP, articleType, brand);
    fixedFee = getFixedFee(aisp, articleType, brand);
  }

  const customerPrice = aisp + gtaFee;
  const commission = (aisp * commissionRate) / 100;

  let reverseLogisticsFee = 0;
  if (isReverseLogistics) {
    if (reverseMode === ReverseLogisticsMode.FIXED) {
      reverseLogisticsFee = REVERSE_LOGISTICS_FEES[level][reverseRegion];
    } else {
      reverseLogisticsFee = (aisp * reversePercent) / 100;
    }
  }

  const taxableValue = aisp / (1 + PRODUCT_GST_RATE);
  const tcs = taxableValue * TCS_RATE_VAL;
  const tds = taxableValue * TDS_RATE_VAL;
  const gstOnFixedFee = fixedFee * GST_RATE;
  const gstOnReverse = reverseLogisticsFee * GST_RATE;
  const totalActualSettlement = aisp - commission - fixedFee - gstOnFixedFee - tcs - tds - reverseLogisticsFee - gstOnReverse;

  return {
    aisp, customerPrice, commissionRate, commission, fixedFee, logisticsFee: gtaFee,
    reverseLogisticsFee, reverseMode, reversePercent, gstOnFees: gstOnFixedFee + gstOnReverse,
    tcs, tds, totalActualSettlement, marketplace: Marketplace.MYNTRA, brand, articleType, level
  };
};

export const findAISPForTarget = (
  target: number,
  level: Level,
  articleType: ArticleType,
  isReverseLogistics: boolean,
  reverseRegion: Region,
  reverseMode: ReverseLogisticsMode = ReverseLogisticsMode.FIXED,
  reversePercent: number = 0,
  marketplace: Marketplace = Marketplace.MYNTRA,
  brand: Brand = Brand.BELLSTONE,
  manualRateCard?: ManualRateCard
): number => {
  // PLATFORM FEE SOLVER 2.0
  // Since payout is piecewise linear with jumps, we use a robust search
  
  // Optimized Search: 
  // AISP is generally between target and target * 2 (with fees and commissions)
  // We use a wider bracket to be safe.
  let left = target;
  let right = target * 10; // Extremely safe upper bound

  for (let i = 0; i < 60; i++) {
    const mid = (left + right) / 2;
    const res = calculateBreakdown(mid, level, articleType, isReverseLogistics, reverseRegion, reverseMode, reversePercent, Marketplace.MYNTRA, brand, manualRateCard);
    
    if (res.totalActualSettlement < target) {
      left = mid;
    } else {
      right = mid;
    }
  }

  return (left + right) / 2;
};
