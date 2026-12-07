import {vi} from "vitest";
export const calls={
 asset:vi.fn(async(_x:any)=>({})),
 ladder:vi.fn(), trailing:vi.fn(),
 preview:vi.fn((..._args:any[])=>({data:undefined,isLoading:false,error:null})),
 market:vi.fn((_pair:string)=>({data:undefined,isLoading:false,error:null}))
};
export const useUpdateAssetConfig=()=>({mutateAsync:calls.asset,mutate:calls.asset,isPending:false});
export const useLadderPreview=(...args:any[])=>calls.preview(...args);
export const useMarketContextPreview=(pair:string)=>calls.market(pair);
export const useUpdateLadderAtrpConfig=()=>({mutate:calls.ladder,isPending:false});
export const useUpdateTrailingBuyLevel1Config=()=>({mutate:calls.trailing,isPending:false});

export const fixture:any={assets:[],config:{id:1,executionFeesJson:{takerFeePct:0}},configError:null};
export const configSave=vi.fn(async(_x:any)=>({}));
export const prohibitedMutation=vi.fn();
export const useAllMarketContextPreviews= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useAllMarketDataHealth= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useDeleteAllOrders= (..._args:any[])=>({mutate:prohibitedMutation,mutateAsync:prohibitedMutation,isPending:false});
export const useDeleteCycleForce= (..._args:any[])=>({mutate:prohibitedMutation,mutateAsync:prohibitedMutation,isPending:false});
export const useDeleteManualCycle= (..._args:any[])=>({mutate:prohibitedMutation,mutateAsync:prohibitedMutation,isPending:false});
export const useDeleteOrder= (..._args:any[])=>({mutate:prohibitedMutation,mutateAsync:prohibitedMutation,isPending:false});
export const useEditImportedCycle= (..._args:any[])=>({mutate:prohibitedMutation,mutateAsync:prohibitedMutation,isPending:false});
export const useEmergencyCloseAll= (..._args:any[])=>({mutate:prohibitedMutation,mutateAsync:prohibitedMutation,isPending:false});
export const useExchangeFeePresets= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaAssetConfigs= (..._args:any[])=>({data:fixture.assets,isLoading:false,isError:false});
export const useIdcaClosedCycles= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaConfig= (..._args:any[])=>({data:fixture.config,isLoading:false,error:fixture.configError,isError:!!fixture.configError});
export const useIdcaControls= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaCycleEvents= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaCycleOrders= (..._args:any[])=>({data:[],isLoading:false});
export const useIdcaCycles= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaEntryDiagnostics= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaEvents= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaEventsCount= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaEventsPurge= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaHealth= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaOrders= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaPerformance= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaSimulationWallet= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaSummary= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaTelegramStatus= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useIdcaTelegramTest= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useImportPosition= (..._args:any[])=>({mutate:prohibitedMutation,mutateAsync:prohibitedMutation,isPending:false});
export const useImportableStatus= (..._args:any[])=>({data:undefined,isLoading:false,error:null});
export const useManualCloseCycle= (..._args:any[])=>({mutate:prohibitedMutation,mutateAsync:prohibitedMutation,isPending:false});
export const useResetSimulationWallet= (..._args:any[])=>({mutate:prohibitedMutation,mutateAsync:prohibitedMutation,isPending:false});
export const useSetCycleStatus= (..._args:any[])=>({mutate:prohibitedMutation,mutateAsync:prohibitedMutation,isPending:false});
export const useToggleSoloSalida= (..._args:any[])=>({mutate:prohibitedMutation,mutateAsync:prohibitedMutation,isPending:false});
export const useToggleTimeStop= (..._args:any[])=>({mutate:prohibitedMutation,mutateAsync:prohibitedMutation,isPending:false});
export const useUpdateIdcaConfig= (..._args:any[])=>({mutate:configSave,mutateAsync:configSave,isPending:false});
export const useUpdateIdcaControls= (..._args:any[])=>({mutate:prohibitedMutation,mutateAsync:prohibitedMutation,isPending:false});
