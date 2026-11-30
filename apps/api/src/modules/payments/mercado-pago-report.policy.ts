import { releaseReportDayRange } from '@saas/contracts';
import { createHash } from 'node:crypto';

export const RELEASE_COLUMNS = ['DATE','SOURCE_ID','EXTERNAL_REFERENCE','RECORD_TYPE','DESCRIPTION','CURRENCY','GROSS_AMOUNT','NET_CREDIT_AMOUNT','NET_DEBIT_AMOUNT','MP_FEE_AMOUNT','SELLER_AMOUNT','TRANSACTION_APPROVAL_DATE','TRANSACTION_DATE','PAYMENT_METHOD','PAYMENT_METHOD_TYPE','APPLICATION_ID','USER_ID'];
export const RELEASE_REQUIRED_COLUMNS=RELEASE_COLUMNS.slice(0,10);
export type ReportIdentity = {accountId:string;beginDate:string;endDate:string;test:boolean;legacyTimezone?:string};

export function matchesReleaseIdentity(row:Record<string,any>, identity:ReportIdentity, kind:'task'|'report', linkedAccount?:string, allowReserve=false) {
  const types=[row.sub_type,row.model,row.report_type].filter(v=>v!=null);
  const samePeriod=(from:string,to:string)=>Math.abs(Date.parse(row.begin_date)-Date.parse(from))<1000 && Math.abs(Date.parse(row.end_date)-Date.parse(to))<=1000;
  let periodMatches=samePeriod(identity.beginDate,identity.endDate);
  // Only old full UTC calendar days qualify for the documented provider normalization.
  // Preserve stored periods and accept exactly the corresponding store calendar day range.
  if(!periodMatches && identity.legacyTimezone && Number.isFinite(Date.parse(identity.beginDate)) && Number.isFinite(Date.parse(identity.endDate))){
    const from=new Date(identity.beginDate).toISOString(),to=new Date(identity.endDate).toISOString();
    if(from.endsWith('T00:00:00.000Z') && /T23:59:59\.(000|999)Z$/.test(to)){
      try{const range=releaseReportDayRange(from.slice(0,10),to.slice(0,10),identity.legacyTimezone);periodMatches=samePeriod(range.from,range.to);}catch{/* invalid legacy range stays rejected */}
    }
  }
  const userPresent=row.user_id!=null;
  const ownerMatches=userPresent?String(row.user_id)===identity.accountId:String(row.account_id)===identity.accountId;
  const internalAccountMatches=linkedAccount?row.account_id!=null&&String(row.account_id)===linkedAccount:kind==='task'&&userPresent?row.account_id!=null:String(row.account_id)===identity.accountId;
  const subtype=row.sub_type??row.subtype;
  const subtypeConsistent=(row.sub_type==null||row.sub_type==='release')&&(row.subtype==null||row.subtype==='release');
  const typeMatches=allowReserve ? subtype==='release' && subtypeConsistent && (kind==='task'
    ? row.is_reserve===true && row.report_type==='bank' && (row.model==null||row.model==='reserve')
    : row.model==='reserve' && (row.report_type==null||row.report_type==='bank'))
    : types.length>0 && types.every(v=>v==='release'||v==='release_report') && (row.subtype==null||row.subtype==='release');
  return /^[a-zA-Z0-9_-]{1,200}$/.test(String(row.id??'')) && ownerMatches && internalAccountMatches && row.currency_id==='BRL' && String(row.format).toUpperCase()==='CSV'
    && typeMatches
    && (kind==='task' ? row.is_test===identity.test : row.is_test===undefined || row.is_test===identity.test)
    && periodMatches;
}

export function releaseConfigAssessment(raw:Record<string,any>|null, timezone:string) {
  const keys = Array.isArray(raw?.columns) ? raw!.columns.map((c:any)=>String(c.key)) : [];
  const missing=RELEASE_REQUIRED_COLUMNS.filter(k=>!keys.includes(k));
  // Masked external credentials cannot safely be replayed in a PUT.
  const shared=Boolean(raw?.sftp_info || raw?.webhook || raw?.webhook_url || raw?.columns?.some((c:any)=>c.alias && c.alias!==c.key));
  const offset = new Intl.DateTimeFormat('en',{timeZone:timezone,timeZoneName:'shortOffset'}).formatToParts(new Date()).find(p=>p.type==='timeZoneName')!.value.replace('GMT','');
  const displayTimezone=offset===''?'GMT+00':`GMT${offset.startsWith('-')?'-':'+'}${offset.replace(/^[+-]/,'').padStart(2,'0')}`;
  const issues=[...(raw?.report_language && !['en','technical_en'].includes(raw.report_language)?['content_not_english']:[]),...(!raw?['missing_configuration']:[]),...(missing.length?['missing_columns']:[]),...(raw && (raw.header_language??raw.report_translation)!=='en'?['headers_not_english']:[]),...(raw && raw.display_timezone!==displayTimezone?['timezone_mismatch']:[]),...(raw?.separator && ![';',','].includes(raw.separator)?['unsupported_separator']:[]),...(raw?.file_config?.compression && raw.file_config.compression!=='none'?['compressed_file']:[])];
  return {status:!raw?'missing':issues.length?'incompatible':'configured',issues,missingColumns:missing,columns:keys,timezone,displayTimezone,sharedSettings:shared,canPrepare:!shared,version:createHash('sha256').update(JSON.stringify(raw)).digest('hex')};
}

export function releaseConfigProposal(raw:Record<string,any>|null, timezone:string):Record<string,any> {
  const assessment=releaseConfigAssessment(raw,timezone);
  if(!assessment.canPrepare)throw new Error('shared_configuration_requires_manual_review');
  const existing=raw??{}, columns=[...(Array.isArray(existing.columns)?existing.columns:[])];
  for(const key of RELEASE_COLUMNS.filter(k=>!['APPLICATION_ID','USER_ID'].includes(k)))if(!columns.some((c:any)=>c.key===key))columns.push({key});
  // Keep existing writable preferences and recipients; never activate scheduling.
  const {id,user_id,account_id,scheduled,date_created,last_modified,...writable}=existing;
  return {...writable,file_name_prefix:existing.file_name_prefix||'pedehub-release',frequency:existing.frequency||{hour:0,type:'daily',value:1},columns,separator:';',display_timezone:assessment.displayTimezone,...(('header_language' in existing || 'report_language' in existing)?{header_language:'en',report_language:'technical_en'}:{report_translation:'en'})};
}

export function reportFailure(stage:string, error:any, creationOutcome='unknown') {
  const http=Number.isInteger(error?.httpStatus)?error.httpStatus:null;
  const code=/^[a-z][a-z0-9_]{1,80}$/.test(error?.officialCode??'')?error.officialCode:null;
  const category=['accepted','completed','task_recovered','progress'].includes(error?.code)?'success':error?.transportKind==='timeout'?'timeout':http===401||http===403?'authorization':http===400||http===422?'validation':http===429?'rate_limit':http&&http>=500?'provider_unavailable':error?.code==='configuration_required'?'configuration':error?.code==='identity_mismatch'?'identity':error?.code==='ambiguous_report'?'ambiguous':error?.code==='no_report_found'?'not_found':error?.code==='provider_unavailable'?'transport':'integrity';
  const integrityChecks=Array.isArray(error?.integrityChecks)?error.integrityChecks.filter((v:unknown)=>typeof v==='string'&&/^[a-z_]{1,40}$/.test(v)).slice(0,10):undefined;
  const integrityReason=category==='integrity'&&/^[a-z_]{1,60}$/.test(error?.code??'')?error.code:undefined;
  return {stage,httpStatus:http,officialCode:code,category,recoverable:['rate_limit','provider_unavailable','transport','timeout','not_found'].includes(category),attemptedAt:new Date().toISOString(),creationOutcome,...(integrityChecks?.length?{integrityChecks}:{}),...(integrityReason?{integrityReason}:{})};
}
