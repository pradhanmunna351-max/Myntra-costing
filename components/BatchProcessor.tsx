
import React, { useState, useRef, useMemo, useEffect } from 'react';
import * as XLSX from 'xlsx';
import { Level, Region, ArticleType, ReverseLogisticsMode, Gender, BusinessBuffers, Marketplace, Brand, ManualRateCard, MarginType } from '../types';
import { findAISPForTarget, calculateBreakdown, calculateTargetFromTP, calculateBaseCost } from '../services/calculatorService';
import { ARTICLE_SPECIFICATIONS, GST_RATE } from '../constants';

interface BatchProcessorProps {
  buffers: BusinessBuffers;
  setBuffers: (val: BusinessBuffers) => void;
  marketplaceData: Record<string, any[]>;
  setMarketplaceData: React.Dispatch<React.SetStateAction<Record<string, any[]>>>;
  manualRateCard: ManualRateCard;
}

const BatchProcessor: React.FC<BatchProcessorProps> = ({ 
  buffers, 
  setBuffers, 
  marketplaceData, 
  setMarketplaceData,
  manualRateCard
}) => {
  const [isProcessing, setIsProcessing] = useState(false);
  const [isBuffersEnabled, setIsBuffersEnabled] = useState(true);
  const currentMarketplace = Marketplace.MYNTRA;
  const fileInputRef = useRef<HTMLInputElement>(null);

  const round = (num: number) => Math.round((num + Number.EPSILON) * 100) / 100;

  const bufferLabelMap: Record<string, string> = {
    adsPercent: 'ADS %',
    dealDiscountPercent: 'DEAL DISCOUNT %',
    reviewPercent: 'REVIEW %',
    profitMarginPercent: 'PROFIT %',
    returnPercent: 'RETURNS %'
  };

  const downloadTemplate = () => {
    const headers = ['Brand*', 'ASIN*', 'Amazon sku*', 'Myntra sku*', 'Sku id*', 'Style id*', 'Gender*', 'Article type*', 'TP (Cost)*'];
    const sampleData = [['CB-COLEBROOK', 'B0SAMPLE', 'AMZ-101', 'MYN-101', 'SKU-01', 'STYLE-A', 'Men', 'Trousers', 350]];
    const ws = XLSX.utils.aoa_to_sheet([headers, ...sampleData]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Template");
    XLSX.writeFile(wb, `Myntra_Template.xlsx`);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsProcessing(true);
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const bstr = evt.target?.result;
        const wb = XLSX.read(bstr, { type: 'binary' });
        const wsname = wb.SheetNames[0];
        const ws = wb.Sheets[wsname];
        const json = XLSX.utils.sheet_to_json(ws) as any[];

        const rows = json.map(row => {
          let tp = parseFloat(String(row['TP COST*'] || row['TP (Cost)*'] || row['TP Cost'] || row['TP'] || 0).replace(/[₹,]/g, ''));
          
          return {
            tp: isNaN(tp) ? 0 : tp,
            brand: (Object.values(Brand).find(v => v.toLowerCase() === String(row['Brand*'] || row['Brand']).toLowerCase()) as Brand) || Brand.BELLSTONE,
            articleCode: row['ARTICLE CODE*'] || row['ARTICLE CODE'] || 'N/A',
            asin: row['ASIN*'] || row['ASIN'] || 'N/A',
            amazonSku: row['AMAZON SKU*'] || row['AMAZON SKU'] || row['Amazon sku*'] || 'N/A',
            myntraSku: row['Myntra sku*'] || row['Myntra SKU'] || 'N/A',
            skuId: row['Sku id*'] || row['Sku ID'] || 'N/A',
            styleId: row['Style id*'] || row['AJIO SKU*'] || row['Style ID'] || row['SKU'] || 'N/A',
            articleType: (Object.values(ArticleType).find(v => v.toLowerCase() === String(row['Article type*'] || row['Article Type']).toLowerCase()) as ArticleType) || ArticleType.TSHIRTS,
            gender: (Object.values(Gender).find(v => v.toLowerCase() === String(row['Gender*'] || row['Gender']).trim().toLowerCase()) as Gender) || Gender.UNISEX,
          };
        }).filter(r => r.tp > 0);

        setMarketplaceData(prev => ({ ...prev, [currentMarketplace]: rows }));
      } catch (err) {
        console.error(err);
        alert("Excel error. Check file format.");
      } finally {
        setIsProcessing(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    };
    reader.readAsBinaryString(file);
  };

  const results = useMemo(() => {
    const activeData = (marketplaceData[currentMarketplace] || []) as any[];

    return activeData.map(row => {
      const baseCost = calculateBaseCost(row.tp, row.brand, row.articleType, buffers);
      const target = isBuffersEnabled 
        ? calculateTargetFromTP(row.tp, row.brand, row.articleType, buffers)
        : row.tp;
      
      const roundedTarget = round(target);
      const markupAmount = round(roundedTarget - baseCost);

      const spec = ARTICLE_SPECIFICATIONS[row.articleType];
      const level = spec?.defaultLevel || Level.LEVEL_2;
      const aisp = findAISPForTarget(target, level, row.articleType, false, Region.LOCAL, ReverseLogisticsMode.FIXED, 0, currentMarketplace, row.brand, manualRateCard);
      const breakdown = calculateBreakdown(aisp, level, row.articleType, false, Region.LOCAL, ReverseLogisticsMode.FIXED, 0, currentMarketplace, row.brand, manualRateCard);
      breakdown.level = level;
      
      return { 
        ...breakdown, 
        baseTp: row.tp, 
        markupAmount, 
        targetSettlement: target, 
        ...row 
      };
    });
  }, [marketplaceData, currentMarketplace, buffers, isBuffersEnabled, manualRateCard]);

  const exportToExcel = () => {
    let wsData: any[][] = [];
    const bufferCols = isBuffersEnabled ? ['MARKUP ADJ (%)', 'MARKUP AMT'] : [];
    
    const headers = [
      'Brand*', 'ASIN*', 'Amazon sku*', 'Myntra sku*', 'Sku id*', 'Style id*', 'Gender*', 'Article type*', 'TP (Cost)*', 
      ...bufferCols, 
      'Global Settlement Goal', 'MRP', 'Customer Price', 'GTA Fee (GT Charges)', 'AISP (Seller Price)', 'Product GST (18%)',
      'Commission % (Inc. GST)', 'Commission Amt (Inc. GST)', 'Fixed Fee (Excl. GST)', 'LEVEL', 
      'Fixed Fee GST AMT', 'TCS', 'TDS', 'Bank Settlement', 'Net Profit'
    ];
    wsData.push(headers);
    results.forEach((item, idx) => {
      const rowIdx = idx + 2;
      
      // Column mapping for Myntra (isBuffersEnabled logic)
      const tpCol = 'I';
      const adjRateCol = 'J';
      // A..I=9, J..K=Buffers(2), L=Goal(12), M=MRP(13), N=Price(14), O=GTA(15), P=AISP(16), Q=GST(17), R=CommRate(18)...
      const goalCol = isBuffersEnabled ? 'L' : 'J';
      const mrpCol = isBuffersEnabled ? 'M' : 'K';
      const custPriceCol = isBuffersEnabled ? 'N' : 'L';
      const gtaCol = isBuffersEnabled ? 'O' : 'M';
      const aispCol = isBuffersEnabled ? 'P' : 'N';
      const gstCol = isBuffersEnabled ? 'Q' : 'O';
      const commRateCol = isBuffersEnabled ? 'R' : 'P';
      const commAmtCol = isBuffersEnabled ? 'S' : 'Q';
      const fixedFeeCol = isBuffersEnabled ? 'T' : 'R';
      const ffGstCol = isBuffersEnabled ? 'V' : 'T';
      const tcsCol = isBuffersEnabled ? 'W' : 'U';
      const tdsCol = isBuffersEnabled ? 'X' : 'V';
      const settlementCol = isBuffersEnabled ? 'Y' : 'W';

      const row: any[] = [item.brand, item.asin, item.amazonSku, item.myntraSku, item.skuId, item.styleId, item.gender, item.articleType, round(item.baseTp)];
      
      if (isBuffersEnabled) {
        row.push(
          buffers.marginAdjustment, 
          { f: `ROUND(${goalCol}${rowIdx}-${tpCol}${rowIdx}, 2)`, v: round(item.markupAmount) }
        );
        // Goal = TP * (1 + AdjRate%)
        row.push({ f: `ROUND(${tpCol}${rowIdx}*(1+${adjRateCol}${rowIdx}/100), 2)`, v: round(item.targetSettlement) });
      } else {
        row.push(round(item.targetSettlement));
      }

      row.push(
        // MRP & Price
        round(item.customerPrice * 1.5), // MRP Placeholder
        { f: `ROUND(${aispCol}${rowIdx}+${gtaCol}${rowIdx}, 2)`, v: round(item.customerPrice) },
        round(item.logisticsFee),  // GTA / GT Charges
        // AISP as value to maintain precision across the complex reverse calculation
        round(item.aisp), 
        { f: `ROUND(${aispCol}${rowIdx}-(${aispCol}${rowIdx}/1.18), 2)`, v: round(item.aisp - (item.aisp / 1.18)) }, // Product GST
        item.commissionRate / 100,
        { f: `ROUND(${aispCol}${rowIdx}*${commRateCol}${rowIdx}, 2)`, v: round(item.commission) },
        { f: `IF(${aispCol}${rowIdx}<1000,27,IF(${aispCol}${rowIdx}<2000,45,61))`, v: round(item.fixedFee) },
        item.level,
        { f: `ROUND(${fixedFeeCol}${rowIdx}*0.18, 2)`, v: round(item.fixedFee * 0.18) },
        { f: `ROUND((${aispCol}${rowIdx}/1.18)*0.01, 2)`, v: round(item.tcs || 0) },
        { f: `ROUND((${aispCol}${rowIdx}/1.18)*0.0075, 2)`, v: round(item.tds || 0) },
        { f: `ROUND(${aispCol}${rowIdx}-${commAmtCol}${rowIdx}-${fixedFeeCol}${rowIdx}-${ffGstCol}${rowIdx}-${tcsCol}${rowIdx}-${tdsCol}${rowIdx}, 2)`, v: round(item.totalActualSettlement) },
        { f: `ROUND(${settlementCol}${rowIdx}-${tpCol}${rowIdx}, 2)`, v: round(item.totalActualSettlement - item.baseTp) }
      );
      wsData.push(row);
    });
    const ws = XLSX.utils.aoa_to_sheet(wsData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "DetailedReport");
    XLSX.writeFile(wb, `Detailed_Report.xlsx`);
  };

  const hasAnyData = Object.values(marketplaceData).some((arr) => (arr as any[]).length > 0);
  const hasCurrentData = ((marketplaceData[currentMarketplace] || []) as any[]).length > 0;

  const clearAllData = () => {
    if (window.confirm("Are you sure you want to clear all imported data?")) {
      setMarketplaceData({
        [Marketplace.MYNTRA]: []
      });
    }
  };

  return (
    <div className="w-full flex flex-col items-center gap-6">
      <div className="w-full max-w-[1200px] flex flex-col md:flex-row justify-between items-center gap-4 px-2">
        <div className="flex bg-white/40 p-1 rounded-xl border border-forest-accent shadow-lg dark:bg-forest-pine/40 dark:border-forest-leaf/20">
          <button 
            className="px-6 py-2 text-[9px] font-black uppercase rounded-lg bg-forest-pine text-white shadow-md dark:bg-forest-leaf"
          >
            Myntra
          </button>
        </div>
        
        <div className="flex items-center gap-3">
          {hasAnyData && (
            <button 
              onClick={clearAllData} 
              className="px-4 py-2 bg-rose-600 text-white border border-rose-700 text-[8px] font-black uppercase rounded-lg tracking-widest hover:bg-rose-700 transition-all shadow-md"
            >
              Flush All Queues
            </button>
          )}
        </div>
      </div>

      <div className="w-full max-w-[1200px] grid grid-cols-1 lg:grid-cols-2 gap-6 px-2">
        <div className="bg-white rounded-3xl shadow-xl ring-1 ring-inset ring-white/40 border border-forest-accent/70 dark:bg-forest-pine/40 overflow-hidden flex flex-col transition-all">
          <div className="p-4 border-b border-forest-accent/50 flex items-center gap-3">
            <span className="w-1.5 h-1.5 bg-forest-leaf rounded-full shadow-[0_0_8px_rgba(45,90,58,0.6)] animate-pulse"></span>
            <h3 className="text-[10px] font-black text-forest-pine dark:text-forest-mint tracking-widest uppercase">
              Batch Pipeline
            </h3>
          </div>
          
          <div className="p-4 flex-grow flex flex-col gap-4">
            <div 
              onClick={() => fileInputRef.current?.click()} 
              className="border-2 border-dashed border-forest-accent rounded-xl p-6 flex flex-col items-center justify-center gap-3 cursor-pointer hover:bg-forest-mint/50 transition-all dark:hover:bg-forest-pine/20 relative group"
            >
              <input type="file" onChange={handleFileUpload} className="hidden" ref={fileInputRef} accept=".xlsx, .xls, .csv" />
              <div className="w-12 h-12 bg-forest-pine text-white rounded-xl flex items-center justify-center shadow-md group-hover:scale-105 transition-all dark:bg-forest-leaf">
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"/></svg>
              </div>
              <div className="text-center space-y-1">
                <div className="font-black text-forest-pine uppercase text-xs tracking-widest dark:text-forest-mint">Import XLS</div>
                <div className="text-[7px] font-bold text-forest-pine/30 uppercase tracking-[0.2em]">Detailed Structure Required</div>
              </div>
            </div>

            <button 
              onClick={downloadTemplate}
              className="w-full py-2 border border-forest-leaf/30 rounded-lg text-[8px] font-black text-forest-leaf uppercase tracking-widest hover:bg-forest-leaf hover:text-white transition-all shadow-sm"
            >
              Download Template
            </button>
          </div>
        </div>
        
        <div className="bg-white rounded-3xl shadow-xl ring-1 ring-inset ring-white/40 border border-forest-accent/70 dark:bg-forest-pine/40 overflow-hidden flex flex-col transition-all">
          <div className="p-4 border-b border-forest-accent/50 flex justify-between items-center">
            <div className="flex items-center gap-3">
              <span className="w-1.5 h-1.5 bg-forest-leaf rounded-full shadow-[0_0_8px_rgba(45,90,58,0.6)]"></span>
              <h3 className="text-[10px] font-black text-forest-pine dark:text-forest-mint tracking-widest uppercase">
                Modifiers
              </h3>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[7px] font-black text-forest-leaf uppercase tracking-[0.1em]">Active</span>
              <button 
                onClick={() => setIsBuffersEnabled(!isBuffersEnabled)} 
                className={`w-10 h-5 rounded-full relative transition-all shadow-inner ring-1 ring-black/5 ${isBuffersEnabled ? 'bg-forest-leaf' : 'bg-forest-accent'}`}
              >
                <div className={`w-3.5 h-3.5 bg-white rounded-full absolute top-0.5 transition-all transform shadow-sm ${isBuffersEnabled ? 'translate-x-6' : 'translate-x-0.5'}`}></div>
              </button>
            </div>
          </div>
          
          <div className={`p-4 transition-opacity duration-300 ${isBuffersEnabled ? 'opacity-100' : 'opacity-20 pointer-events-none'}`}>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[7px] font-black text-forest-pine/40 uppercase tracking-widest dark:text-forest-sage/60">Margin Type</label>
                <div className="flex bg-forest-mint/30 p-0.5 rounded-lg border border-forest-accent/20 dark:bg-forest-pine/40">
                  {(['PERCENT', 'VALUE'] as MarginType[]).map(type => (
                    <button 
                      key={type}
                      onClick={() => setBuffers({...buffers, marginType: type as any})}
                      className={`flex-1 py-1 text-[7px] font-black uppercase rounded transition-all ${buffers.marginType === type ? 'bg-forest-pine text-white shadow-sm dark:bg-forest-leaf' : 'text-forest-pine/40 hover:text-forest-pine'}`}
                    >
                      {type}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1">
                <div className="flex justify-between items-center">
                  <label className="text-[7px] font-black text-forest-pine/40 uppercase tracking-widest dark:text-forest-sage/60">Adjustment</label>
                  <div className="flex gap-1">
                    {[40, 60].map(v => (
                       <button 
                        key={v}
                        onClick={() => setBuffers({...buffers, marginAdjustment: v})}
                        className="text-[6px] font-black px-1 py-0.5 bg-forest-accent/30 rounded hover:bg-forest-leaf hover:text-white transition-colors"
                      >
                        {v}{buffers.marginType === MarginType.PERCENT ? '%' : ''}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="relative group">
                  <input 
                    type="number" 
                    value={buffers.marginAdjustment} 
                    onChange={(e) => setBuffers({...buffers, marginAdjustment: Number(e.target.value)})} 
                    className="w-full px-2 py-1.5 bg-forest-mint/40 border border-forest-accent rounded-lg font-black text-xs text-forest-pine outline-none focus:border-forest-leaf shadow-inner dark:bg-forest-pine/60 dark:text-forest-mint" 
                  />
                  <div className="absolute right-2 top-1/2 -translate-y-1/2 text-forest-leaf font-black text-[10px] opacity-20 group-focus-within:opacity-100">
                    {buffers.marginType === 'PERCENT' ? '%' : '₹'}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {results.length > 0 && (
        <div className="w-full max-w-[1200px] px-2 mt-4">
          <div className="bg-forest-pine p-6 rounded-3xl flex flex-col md:flex-row justify-between items-center shadow-xl border border-white/10 dark:bg-forest-leaf relative overflow-hidden group">
            <div className="flex flex-col mb-3 md:mb-0 relative z-10">
              <span className="text-[8px] font-black text-forest-accent/40 uppercase tracking-widest mb-1">Queue Clear</span>
              <span className="text-2xl font-black text-white tracking-tighter italic">{results.length} SKUs Processed</span>
            </div>
            <button 
              onClick={exportToExcel}
              className="px-6 py-3 bg-white text-forest-pine rounded-xl font-black text-[10px] uppercase tracking-widest hover:scale-105 transition-all shadow-md ring-1 ring-white relative z-10"
            >
              Export Global Report
            </button>
          </div>
        </div>
      )}

      {results.length > 0 && (
        <div className="w-full max-w-full px-2 pb-12 mt-4 overflow-x-auto">
           <div className="bg-white rounded-3xl border border-forest-accent shadow-xl ring-1 ring-white/60 dark:bg-forest-pine/40 dark:border-forest-leaf/20 overflow-hidden">
             <div className="overflow-x-auto min-w-full">
               <table className="w-full text-[9px] text-left border-collapse min-w-[2400px]">
                 <thead className="bg-forest-mint/90 dark:bg-forest-pine/80 border-b border-forest-accent">
                   <tr className="divide-x divide-forest-accent/30">
                     <th className="px-4 py-3 font-black uppercase text-forest-pine tracking-widest dark:text-forest-sage">Brand</th>
                     <th className="px-4 py-3 font-black uppercase text-forest-pine tracking-widest dark:text-forest-sage">Amazon SKU</th>
                     <th className="px-4 py-3 font-black uppercase text-forest-pine tracking-widest dark:text-forest-sage">Myntra SKU</th>
                     <th className="px-4 py-3 font-black uppercase text-forest-pine tracking-widest dark:text-forest-sage">Article Type</th>
                     <th className="px-4 py-3 font-black uppercase text-forest-pine tracking-widest dark:text-forest-sage">TP Cost</th>
                     <th className="px-4 py-3 font-black uppercase text-forest-pine tracking-widest dark:text-forest-mint bg-forest-mint/50">Target Goal</th>
                     <th className="px-4 py-3 font-black uppercase text-forest-pine tracking-widest dark:text-forest-mint bg-forest-mint/50">AISP (Selling)</th>
                     <th className="px-4 py-3 font-black uppercase text-forest-pine tracking-widest dark:text-forest-mint">Payout</th>
                     <th className="px-4 py-3 font-black uppercase text-forest-pine tracking-widest dark:text-forest-mint">Net Profit</th>
                     <th className="px-4 py-3 font-black uppercase text-forest-pine tracking-widest dark:text-forest-mint">Comm %</th>
                     <th className="px-4 py-3 font-black uppercase text-forest-pine tracking-widest dark:text-forest-mint text-right">Efficiency</th>
                   </tr>
                 </thead>
                 <tbody className="divide-y divide-forest-accent/20">
                   {results.map((row, idx) => {
                     const profit = round(row.totalActualSettlement - row.baseTp);

                     return (
                       <tr key={idx} className="hover:bg-forest-mint/80 dark:hover:bg-forest-pine/40 transition-all divide-x divide-forest-accent/10">
                         <td className="px-4 py-2.5 font-black text-forest-pine dark:text-forest-mint">{row.brand}</td>
                         <td className="px-4 py-2.5 text-forest-pine/60 dark:text-forest-sage/60">{row.amazonSku}</td>
                         <td className="px-4 py-2.5 text-forest-pine/60 dark:text-forest-sage/60">{row.myntraSku}</td>
                         <td className="px-4 py-2.5 text-forest-pine/60 dark:text-forest-sage/60">{row.articleType}</td>
                         <td className="px-4 py-2.5 font-bold text-forest-pine dark:text-forest-mint">₹{row.baseTp.toFixed(2)}</td>
                         <td className="px-4 py-2.5 font-black text-forest-pine dark:text-forest-mint bg-forest-mint/40">₹{row.targetSettlement.toFixed(2)}</td>
                         <td className="px-4 py-2.5 font-black text-forest-pine text-[10px] dark:text-forest-mint bg-forest-mint/20">₹{row.aisp.toFixed(2)}</td>
                         <td className="px-4 py-2.5 font-black text-forest-leaf dark:text-forest-sage">₹{row.totalActualSettlement.toFixed(2)}</td>
                         <td className={`px-4 py-2.5 font-black ${profit >= 0 ? 'text-forest-leaf' : 'text-rose-500'}`}>₹{profit.toFixed(2)}</td>
                         <td className="px-4 py-2.5 font-bold text-forest-leaf dark:text-forest-sage">{row.commissionRate}%</td>
                         <td className="px-4 py-2.5 font-black text-right">
                           <span className={`px-3 py-1 rounded-md italic border ${profit >= 0 ? 'bg-forest-leaf/10 text-forest-leaf border-forest-leaf/30' : 'bg-rose-50 text-rose-500 border-rose-500/30'}`}>{profit >= 0 ? 'PROFITABLE' : 'LOSS'}</span>
                         </td>
                       </tr>
                     );
                   })}
                 </tbody>
               </table>
             </div>
           </div>
        </div>
      )}
    </div>
  );
};

export default BatchProcessor;
