import {collectDocentPhotoReferences,PHOTO_REFERENCE_INSTRUCTIONS} from '@/lib/docent-photo-references';
import {archiveImageBlocks} from '@/lib/mcp-archive-images';
import {livePublicDataTool, lookupLivePublicData} from '@/lib/live-public-data';
import {bigQueryAreaCandidates,bigQueryGitHubCandidates,bigQueryHansungArchive,bigQueryPlaceCandidates} from '@/lib/bigquery-place';
import {env} from '@/lib/runtime-env';
import {searchResearchRecords,placeResearchCandidates} from '@/lib/research-catalog';
import {searchDistrictArchive} from '@/lib/district-archive';
import {exactAddressMatch} from '@/lib/place-mentions';
import {z} from 'zod';
import {archiveStats, archivePlaceEvidenceLinks,archiveApprovedHistoricalFacts} from '@/lib/archive-db';
import {getDocentStory, getFullDocentStory,getPlaceNamePhotos,getRegionalHistoricalPhotoPreviews,misnamedPhotoSources,selectDocentPhotos} from '@/lib/docent-data';
import {getDocentVideoCandidates} from '@/lib/docent-videos';
import {resolveMcpMapAddress as mapAddress} from '@/lib/mcp-map-address';
import {readAttachedPhoto} from '@/lib/mcp-photo';
import {photoResearchThumbnail} from '@/lib/photo-research';
import {coordinates, searchAddresses, ServiceError, verifyAddress} from '@/lib/providers';
import {parcelNumber} from '@/lib/place-context';
import {guidePhotos,presentGuidePhoto, getPlaceRegisterContext, generatePlaceAnswer, placeAnswerStats, pickScenes, validateAnswer, sceneSource, logClientDocent, QUESTION_TYPES} from '@/lib/place-answer';
import {handleMcpMessage, rpcError, textResult, type McpTool, type McpToolResult} from '@/lib/mcp-protocol';
import {auditedCall,clientHint} from '@/lib/mcp-audit';
import {originError,configuredMcpOrigins,acceptError,protocolError,allowMcpRequest,unsupportedMcpMethod} from '@/lib/mcp-http';
import {docentTourInstructions} from '@/lib/docent-tour-builder';
import {buildPlaceDocentTourV2} from '@/lib/docent-tour-integration';
import {LANDMARK_INSTRUCTIONS,landmarkStory} from '@/lib/landmark-docent';
import {answerLanguage,choiceNotes,hasHangul,KOREAN_NAME_HINT,languageInstructions,localizePhotoNotes} from '@/lib/answer-language';
import {searchKakaoPlace} from '@/lib/kakao-place';
import {galleryMode,galleryVariant} from '@/lib/docent-gallery';
import {showPlacePhotosTool,showPlacePhotos,SHOW_PLACE_PHOTOS} from '@/lib/place-photo-card';

export const dynamic = 'force-dynamic';
const MAX_BODY_BYTES = 32768;
const SCOPE_INSTRUCTIONS = 'districtArchive와 bigQueryAreaResearch는 주소가 똑같지 않아도 동 이름·장소 이름·지번·좌표로 찾은 자료입니다. 각 자료의 scope와 scopeNote가 말하는 범위 안에서만 쓰세요. neighborhood·nearby·same_road는 동네 이야기로만 들려주고(“같은 ○○동에서는”), 이 건물의 기록·사진·사건으로 쓰지 마세요. same_name·same_parcel·same_address·same_building_number도 지금 건물과 같은 곳인지는 확인되지 않았으니, 쓸 때 그 대목에서 한 번 밝히세요. 제목·날짜·제공기관 또는 신문사는 링크나 출처 목록에 적고 sourceUrl을 붙이세요. 이용조건이 확인되지 않은 사진은 이미지를 직접 싣지 말고 원문 링크로 안내하세요.';
const toPoint = (point: {status?: string; x?: unknown; y?: unknown} | null) => point?.status === 'verified' && point.x != null && point.y != null
  ? {longitude: Number(point.x), latitude: Number(point.y)} : null;
/** The area search can do without coordinates, so a slow map lookup must not hold it up. */
const pointSoon = (point: Promise<Parameters<typeof toPoint>[0]>) => Promise.race([point, new Promise<null>(resolve => setTimeout(resolve, 3000, null))]);
/** Last in the instructions, so the language to write in is the freshest thing the calling AI has read. */
const languageBlock = (language: ReturnType<typeof answerLanguage>) => { const text = languageInstructions(language); return text ? '\n' + text : ''; };
const headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'};

const LANGUAGE_PROPERTY = {type:'string',maxLength:35,description:'해설을 받을 사용자의 언어 코드(예: ko, en, ja, zh-Hans, zh-Hant, vi, fr). 비우면 question의 언어로 판단합니다. address와 place는 어떤 언어로 물었든 한국어 이름으로 바꿔 넣으세요'};

const tools: McpTool[] = [
  livePublicDataTool,
  {
    name:'extract_photo_location',
    description:'사용자가 첨부한 원본 JPEG/HEIC 사진 파일에서 실제 EXIF GPS·촬영일을 읽고 서울 주소 후보를 반환합니다. 이미지 외관으로 추측하지 않습니다. 파일 첨부를 file로 전달하세요. GPS가 제거됐으면 원본 재첨부·웹 원본 선택·주소 입력을 안내하세요. 반환된 주소는 촬영 위치이며 사용자가 확인한 후보 token으로 prepare_place_answer를 호출한 뒤 사진·영상·출처를 포함한 도슨트를 작성하세요. 원본은 처리 중 메모리에서만 읽고 저장하지 않습니다.',
    inputSchema:{type:'object',properties:{file:{type:'object',properties:{download_url:{type:'string',maxLength:12000},file_id:{type:'string',maxLength:300},mime_type:{type:'string',maxLength:100},file_name:{type:'string',maxLength:300}},required:['download_url','file_id'],additionalProperties:false}},additionalProperties:false},
    _meta:{'openai/fileParams':['file']},
    annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true}
  },
  {
    name:'resolve_photo_location',
    description:'사진 EXIF 또는 사용자가 공유한 실제 GPS 좌표를 서울 주소 후보로 변환합니다. latitude=위도, longitude=경도입니다. 사진을 보고 좌표를 추측하지 마세요. GPS가 전달되지 않았다면 빈 입력으로 안내를 받거나 주소를 요청하세요. 후보는 사용자가 확인한 후 token으로 조회하세요. 촬영 위치는 피사체의 건물·부지 동일성을 증명하지 않습니다.',
    inputSchema:{type:'object',properties:{latitude:{type:'number',minimum:-90,maximum:90},longitude:{type:'number',minimum:-180,maximum:180}},additionalProperties:false},
    annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true}
  },
  {
    name:'prepare_place_answer',
    description:'사용자 자신의 AI가 분류·도슨트 작성에 사용할 사진·영상 후보·역사·출처와 작성 지침을 반환합니다. 서버 AI 호출은 0회입니다. 먼저 질문 유형을 분류해 questionType에 넣고, 먼저 MCP 기록 사진의 장소 범위·출처·이용조건을 확인하고, 사진은 해설 중 해당 문단 바로 뒤에서 show_place_photos로 1~2장씩 표시하고, 문단(부)마다 이를 반복합니다(해설 끝에 몰아서 보여 주지 않습니다). 해설에는 날짜·출처·원문 링크를 붙이세요. 일반 이미지 검색 결과는 MCP 원본 사진인 것처럼 표시하지 마세요. 웹 검색 사진은 show_place_photos에 넘기지 말고 해설 끝의 「웹 검색 참고 사진」 별도 섹션에만 출처 안내와 함께 보여 주세요. 해설은 보고서처럼 정리하지 말고 instructions의 [도슨트의 말하기]대로 관람객 옆에서 말하듯 쓰세요. no_records여도 일반 해설을 완성하세요. token·address·place 중 하나가 필요합니다. 다리·광장·공원처럼 도로명주소가 없는 곳은 place에 장소명을 넣으세요. 주소를 찾지 못하면 같은 이름으로 조사자료를 검색해 7부 도슨트 근거를 만듭니다. 장소와 동네를 구분하고 기록을 인용한 곳에 출처를 붙이세요.',
    inputSchema:{type:'object',properties:{token:{type:'string',minLength:1,maxLength:6000},address:{type:'string',minLength:2,maxLength:100},place:{type:'string',minLength:2,maxLength:100,description:'도로명주소가 없는 다리·광장·공원 등의 장소명(예: 성수대교)'},question:{type:'string',maxLength:300,description:'사용자가 쓴 언어 그대로 넣으세요'},language:LANGUAGE_PROPERTY,questionType:{type:'string',enum:[...QUESTION_TYPES]}},oneOf:[{required:['token']},{required:['address']},{required:['place']}],additionalProperties:false},
    annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true}
  },
  {
    name:'validate_place_answer',
    description:'MCP 동네 기록을 사용한 문단만 같은 token·question의 근거 기록과 기계적으로 대조합니다. 미등록 근거 id·추가 숫자·과도한 문장 길이를 걸러 냅니다. AI를 호출하지 않으며 의미적 사실 전체를 보증하지 않습니다. 거절된 문단은 수정하거나 보류하세요.',
    inputSchema:{type:'object',properties:{
      token:{type:'string',minLength:1,maxLength:6000},question:{type:'string',maxLength:300},
      answer:{type:'object',properties:{question_type:{type:'string',enum:[...QUESTION_TYPES]},paragraphs:{type:'array',minItems:1,maxItems:6,items:{type:'object',properties:{heading:{type:'string',maxLength:40},text:{type:'string',minLength:1,maxLength:600},evidence_ids:{type:'array',minItems:1,maxItems:14,items:{type:'string',maxLength:200}}},required:['heading','text','evidence_ids'],additionalProperties:false}},held:{type:'array',maxItems:4,items:{type:'string',maxLength:200}}},required:['question_type','paragraphs','held'],additionalProperties:false}
    },required:['token','answer'],additionalProperties:false},
    annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}
  },
  {
    name: 'search_place',
    description: '서울 도로명·지번 주소를 검색합니다. 후보의 token을 get_place_history에 전달하세요. 단일 주소는 바로 해설하고 모호하면 후보 주소만 표시하세요.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {type: 'string', minLength: 2, maxLength: 100, description: '예: 신촌로 83'},
        page: {type: 'integer', minimum: 1, maximum: 100, default: 1},
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: true},
  },
  {
    name: 'get_place_history',
    description: '주소 token으로 동네 역사·사진과 GitHub 조사자료 후보를 조회합니다. token 없이 query(예: 세운상가, 정독도서관)로 GitHub CSV 메타데이터를 직접 검색할 수 있습니다. 후보는 검토·권리·장소 상태와 출처행을 보존하며 확정 근거가 아닙니다. 동네 기록을 해당 건물의 역사로 단정하지 마세요.',
    inputSchema: {
      type: 'object',
      properties: {
        token: {type: 'string', minLength: 1, maxLength: 6000},
        query: {type: 'string', minLength: 2, maxLength: 100, description: 'GitHub 조사자료 키워드 검색'},
        district: {type: 'string', minLength: 2, maxLength: 20, description: '조사자료 자치구 필터. query와 함께 넣으면 그 구의 사진·기사 목록에서도 동 이름이나 장소 이름으로 찾습니다'},
        offset: {type: 'integer', minimum: 0, maximum: 10000, default: 0},
        limit: {type: 'integer', minimum: 1, maximum: 12, default: 6},
      },
      anyOf: [{required: ['token']}, {required: ['query']}],
      additionalProperties: false,
    },
    annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
  },
  {
    name: 'generate_place_answer',
    description: '호환용 이름입니다. prepare_place_answer와 같은 근거 묶음을 반환합니다. 서버는 답변을 생성하지 않습니다. 호출한 당신의 AI가 질문을 분류하고 사진·출처를 포함한 도슨트 답변을 작성하세요.',
    inputSchema: {
      type: 'object',
      properties: {
        token: {type: 'string', minLength: 1, maxLength: 6000, description: 'search_place 후보의 token'},
        address: {type: 'string', minLength: 2, maxLength: 100, description: 'token이 없을 때 주소. 후보가 하나일 때만 바로 진행합니다.'},
        place: {type: 'string', minLength: 2, maxLength: 100, description: '도로명주소가 없는 장소명(예: 성수대교)'},
        question: {type: 'string', maxLength: 300, description: '예: 1960년대에는 어떤 모습이었나요? 비우면 동네 소개'},
        language: LANGUAGE_PROPERTY,
      },
      additionalProperties: false,
    },
    annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: true},
  },
  {
    name: 'get_answer_stats',
    description: '클라이언트 AI 도슨트 흐름의 검색 성공률·P95 지연·기계적 근거 검증 통계와 KPI 목표를 조회합니다. 사용자 토큰·최종 답변 완료·의미적 정확도는 관측할 수 없어 미측정으로 표시합니다.',
    inputSchema: {type: 'object', properties: {days: {type: 'integer', minimum: 1, maximum: 365, default: 30}}, additionalProperties: false},
    annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
  },
  {
    name: 'get_archive_stats',
    description: '연결된 D1 DB의 자료·본문·첨부·지역 분류 건수를 실제 조회합니다. 지역 분류 건수는 해당 지역의 역사 본문 확보 건수와 다릅니다.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false},
    annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
  },
  showPlacePhotosTool,
];

const searchInput = z.object({
  query: z.string().trim().min(2).max(100),
  page: z.number().int().min(1).max(100).default(1),
}).strict();
const historyInput = z.object({
  token: z.string().min(1).max(6000).optional(),
  query: z.string().trim().min(2).max(100).optional(),
  district: z.string().trim().min(2).max(20).optional(),
  offset: z.number().int().min(0).max(10000).default(0),
  limit: z.number().int().min(1).max(12).default(6),
}).strict().refine(v=>Boolean(v.token)||Boolean(v.query),{message:'token 또는 query가 필요합니다'});

const answerInput = z.object({
  token: z.string().min(1).max(6000).optional(),
  address: z.string().trim().min(2).max(100).optional(),
  place: z.string().trim().min(2).max(100).optional(),
  question: z.string().trim().max(300).optional(),
  questionType: z.enum(QUESTION_TYPES).optional(),
  language: z.string().trim().max(35).optional(),
}).strict().refine(v => [v.token, v.address, v.place].filter(Boolean).length === 1, {message: 'token·address·place 중 하나만 필요합니다'});

const locationInput=z.object({latitude:z.number().finite().min(-90).max(90).optional(),longitude:z.number().finite().min(-180).max(180).optional()}).strict()
  .refine(v=>(v.latitude===undefined)===(v.longitude===undefined),{message:'위도와 경도를 함께 전달하세요'});
const photoInput=z.object({file:z.object({download_url:z.string().min(1).max(12000),file_id:z.string().min(1).max(300),mime_type:z.string().max(100).optional(),file_name:z.string().max(300).optional()}).strict().optional()}).strict();
const validationInput=z.object({
  token:z.string().min(1).max(6000),question:z.string().trim().max(300).optional(),
  answer:z.object({question_type:z.enum(QUESTION_TYPES),
    paragraphs:z.array(z.object({heading:z.string().max(40),text:z.string().min(1).max(600),evidence_ids:z.array(z.string().max(200)).min(1).max(14)}).strict()).min(1).max(6),
    held:z.array(z.string().max(200)).max(4)}).strict()
}).strict();

async function execute(request: Request, name: string, args: Record<string, unknown>): Promise<McpToolResult> {
  const startedAt=Date.now();
  try {
    switch (name) {
      case 'lookup_live_public_data':
        return textResult(await lookupLivePublicData(args, name => (env as unknown as Record<string,string|undefined>)[name]));
      case 'extract_photo_location': {
        const {file}=photoInput.parse(args);
        if(!file)return textResult({status:'needs_file',nextAction:'GPS가 보존된 원본 JPEG/HEIC를 파일로 첨부해 주세요. 첨부가 MCP에 전달되지 않으면 https://seoul-place-history.xeonire.chatgpt.site 에서 원본 사진을 선택하고 확인된 주소를 공유하세요.',note:'이미지 미리보기만으로 좌표를 추측하지 마세요.'});
        const {location,capturedAt,utcOffset}=await readAttachedPhoto(file.download_url);
        if(location.status!=='ready')return textResult({status:location.status,locationSource:'photo_exif',nextAction:location.status==='outside_seoul'?'서울 지역 원본 사진 또는 서울 주소를 입력해 주세요.':'촬영 위치정보가 보존된 원본 JPEG/HEIC를 다시 첨부하거나 웹에서 원본 사진·현재 위치·주소 입력을 사용하세요.',note:'위치를 추정하지 않았습니다. 스크린샷·공유 과정에서 GPS가 제거될 수 있습니다.'});
        const result=await mapAddress(location.point.x,location.point.y,env);
        return textResult({...result,status:result.candidates.length?'confirm_address':'needs_address',needsConfirmation:true,locationSource:'photo_exif',coordinates:{latitude:location.point.y,longitude:location.point.x},capturedAt,capturedAtUtcOffset:utcOffset,capturedAtNote:utcOffset?'카메라 기록 시각·UTC 오프셋':'카메라 기록 시각이며 시간대는 미확인입니다.',photoStored:false,note:'촬영 위치의 주소 후보입니다. 피사체의 건물·부지와 같다고 단정하지 마세요. 후보를 확인한 뒤 token으로 prepare_place_answer를 호출하세요.'});
      }
      case 'resolve_photo_location': {
        const input=locationInput.parse(args);
        if(input.latitude===undefined||input.longitude===undefined)return textResult({status:'needs_location',nextAction:'주소 입력 또는 위치 공유를 요청하세요. 사진만 있다면 도슨트 웹에서 원본 사진을 선택해 주소를 확인할 수 있습니다.',note:'AI 앱에서 사진 GPS가 전달되지 않을 수 있습니다. 이미지 모습으로 위치를 추측하지 마세요.'});
        const result=await mapAddress(input.longitude,input.latitude,env);
        return textResult({...result,status:result.candidates.length?'confirm_address':'needs_address',needsConfirmation:true,note:'좌표는 촬영 위치입니다. 피사체의 위치 또는 건물 역사로 단정하지 마세요. 주소 후보를 확인한 뒤 token을 사용하세요.'});
      }
      case 'validate_place_answer': {
        const started=Date.now();const input=validationInput.parse(args);
        const address=await verifyAddress(input.token,env);
        const story=getFullDocentStory(address.sggNm,address.emdNm);
        const question=input.question||story.dong+'의 시간을 안내해 주세요.';
        const scenes=pickScenes(story,question,14,address.bdNm);
        const checked=validateAnswer(input.answer,scenes);
        await logClientDocent(env.DB,{event:'validation',ms:Date.now()-started,ok:checked.omitted===0,records:scenes.length,type:checked.questionType,kept:checked.paragraphs.length,omitted:checked.omitted});
        const used=new Set(checked.paragraphs.flatMap(p=>p.evidenceIds));
        return textResult({...checked,sources:scenes.filter(s=>used.has(s.id)).map(sceneSource),valid:checked.paragraphs.length>0&&checked.omitted===0,
          verification:'mechanical_only',note:'근거 id·숫자·길이 검사입니다. 의미적 사실 일치와 장소 동일성은 별도로 확인해야 합니다.'});
      }
      case 'search_place': {
        const input = searchInput.parse(args);
        return textResult(await searchAddresses(input.query, input.page, env));
      }
      case 'get_place_history': {
        const input = historyInput.parse(args);
        if(!input.token){
          const [bigQueryGitHubResearch,hansungArchive] = await Promise.all([
            bigQueryGitHubCandidates(request,input), bigQueryHansungArchive(request,input),
          ]);
          const districtArchive = input.district && input.query
            ? await searchDistrictArchive({district:input.district,...(/^[가-힣]+(?:\d*동|\d가)$/.test(input.query) ? {dong:input.query} : {placeName:input.query})},{limit:input.limit,offset:input.offset}) : undefined;
          return textResult({...searchResearchRecords(input),districtArchive,bigQueryGitHubResearch,hansungArchive});
        }
        const address = await verifyAddress(input.token, env);
        const research=input.query?searchResearchRecords({query:input.query,district:input.district,offset:input.offset,limit:input.limit}):placeResearchCandidates(address.sggNm,address.emdNm,address.bdNm);
        const story = getDocentStory(address.sggNm, address.emdNm, [address.bdNm].filter(Boolean));
        const scenes = story.scenes.slice(input.offset, input.offset + input.limit).map(scene => ({
          id: scene.id,
          kind: scene.kind,
          date: scene.date,
          year: scene.year,
          title: scene.title,
          text: scene.text,
          scope: scene.scope,
          cutCount: scene.cutCount,
          photos: scene.photos.slice(0, 1).map(photo => ({
            previewUrl: photoResearchThumbnail(photo),
            sourceUrl: photo.sourceUrl,
            provider: photo.provider,
            relation: photo.relation,
            note: '이미지 이용조건과 장소 관계는 제공기관 원문을 확인해 주세요.',
          })),
          evidence: scene.evidence,
        }));
        const nextOffset = input.offset + scenes.length;
        const [districtArchive,bigQueryAreaResearch,bigQueryResearch,bigQueryGitHubResearch,hansungArchive] = await Promise.all([
          searchDistrictArchive({...address,district:address.sggNm,dong:address.emdNm,placeName:address.bdNm},input),
          pointSoon(coordinates(address,env).catch(() => null)).then(point => bigQueryAreaCandidates(request,{...address,pnu:parcelNumber(address)},toPoint(point),input.limit,input.offset)),
          bigQueryPlaceCandidates(request,address,input.limit,input.offset),
          bigQueryGitHubCandidates(request,{district:address.sggNm,dong:address.emdNm,placeName:address.bdNm,query:input.query,limit:input.limit,offset:input.offset}),
          bigQueryHansungArchive(request,{...input,roadAddr:address.roadAddr,district:address.sggNm}),
        ]);
        const [placeEvidenceLinks,regionalHistoryFacts]=await Promise.all([archivePlaceEvidenceLinks(env.DB,{buildingManagementNumber:address.bdMgtSn,pnu:parcelNumber(address)}),archiveApprovedHistoricalFacts(env.DB,address.sggNm,address.emdNm)]);
        const registerContext=await getPlaceRegisterContext(address,env);
        return textResult({
          address,research,districtArchive,bigQueryResearch,bigQueryAreaResearch,bigQueryGitHubResearch,hansungArchive,placeEvidenceLinks,
          place: {records: registerContext.records},
          registerDiagnostics:registerContext.diagnostics,
          neighborhood: {
            district: story.district,
            dong: story.dong,
            scenes,
            total: story.total,
            offset: input.offset,
            nextOffset: nextOffset < story.scenes.length ? nextOffset : null,
            sceneCount: story.scenes.length,
            photoRecords: story.photoRecords,
            photoGroups: story.photoGroups,
            unpictured: story.unpictured,
          },
          note: '장면은 동네 또는 자치구 범위의 기록입니다. 입력한 건물·부지와의 동일성을 뜻하지 않습니다. 출처별 확인 범위를 함께 읽어 주세요.',
        });
      }
      case 'prepare_place_answer':
      case 'generate_place_answer': {
        const input = answerInput.parse(args);
        const language = answerLanguage(input.language, input.question);
        const notes = choiceNotes(language);
        // The address service and the archive only know Korean names, so ask the calling AI to restate the place.
        if (input.address && !hasHangul(input.address)) {
          return textResult({needsChoice: true, needsKoreanName: true, language, note: notes.notFound, nextAction: KOREAN_NAME_HINT, candidates: []});
        }
        let token = input.token;
        let landmarkName = input.place ?? null;
        if (!token && !landmarkName) {
          const found = await searchAddresses(input.address!, 1, env);
          // A landmark name (bridge, plaza, park) has no road address; continue with the place-name flow.
          if (!found.candidates.length) landmarkName = input.address!;
          else if (exactAddressMatch(input.address!, found.candidates, found.total)) token = exactAddressMatch(input.address!, found.candidates, found.total)!.token;
          else if (found.candidates.length !== 1 || found.total !== 1) {
            return textResult({needsChoice: true, language, note: found.candidates.length ? notes.choose : notes.notFound, candidates: found.candidates.slice(0, 10).map(c => ({roadAddr: c.roadAddr, jibunAddr: c.jibunAddr, token: c.token}))});
          }
          else token = found.candidates[0].token;
        }
        if (landmarkName) {
          const kakao = await searchKakaoPlace(landmarkName, env);
          const location = kakao ? await mapAddress(kakao.x, kakao.y, env).then(result => result.location).catch(() => null) : null;
          const landmark = landmarkStory(landmarkName, location);
          if (!landmark.story.scenes.length && !kakao) {
            return textResult({needsChoice: true, language, note: notes.notFound, ...(hasHangul(landmarkName) ? {} : {needsKoreanName: true, nextAction: KOREAN_NAME_HINT}), candidates: []});
          }
          const place = landmark.address.bdNm, district = landmark.story.district, dong = landmark.story.dong;
          const packet = await generatePlaceAnswer({address:landmark.address,story:landmark.story,question:input.question||`${place}의 역사를 도슨트로 안내해 주세요.`,questionType:input.questionType});
          await logClientDocent(env.DB,{event:'retrieval',ms:Date.now()-startedAt,ok:packet.status==='ready',records:packet.neighborhood.selected,type:input.questionType});
          // Dong-level videos are about the neighborhood, not the landmark; keep only those that name it.
          const placeKey = place.normalize('NFKC').replace(/\s+/g,'');
          const dongVideos = district ? await getDocentVideoCandidates(district,dong).catch(() => ({records:[]})) : {records:[]};
          const videos = {...dongVideos,records:dongVideos.records.filter(video=>String(video.title||'').normalize('NFKC').replace(/\s+/g,'').includes(placeKey))};
          const regular = guidePhotos(packet).map(photo=>presentGuidePhoto(photo,{district,dong,buildingName:place}));
          const regionalPhotos = district && dong ? getRegionalHistoricalPhotoPreviews(district,dong) : [];
          const photos = localizePhotoNotes(selectDocentPhotos([...getPlaceNamePhotos(place),...regular,...regionalPhotos]),language,district,dong);
          const roadview = {provider:'카카오맵',searchUrl:kakao?.placeUrl||'https://map.kakao.com/link/search/'+encodeURIComponent(place),url:kakao?`https://map.kakao.com/link/roadview/${kakao.y},${kakao.x}`:null};
          const [districtArchive,bigQueryAreaResearch] = district ? await Promise.all([
            searchDistrictArchive({district,dong,placeName:place}),
            bigQueryAreaCandidates(request,{sggNm:district,emdNm:dong,bdNm:place},kakao?{longitude:kakao.x,latitude:kakao.y}:null),
          ]) : [undefined,undefined];
          const photoReferences=collectDocentPhotoReferences({placeName:place,districtArchive,bigQueryAreaResearch,excludeSources:misnamedPhotoSources});
          const responsePacket = {...packet,language,districtArchive,bigQueryAreaResearch,place:{name:place,records:[],status:'landmark_by_name'},
            landmark:{name:place,district:district||null,dong:dong||null,matchedBy:kakao?'kakao_keyword+research_catalog':'research_catalog',researchTotal:landmark.research.total,landmarkRecords:landmark.landmarkSceneCount,neighborhoodRecords:landmark.neighborhoodSceneCount,roadAddress:null,
              kakaoPlace:kakao?{name:kakao.name,category:kakao.category,addressName:kakao.addressName,placeUrl:kakao.placeUrl}:null,coordinates:kakao?{latitude:kakao.y,longitude:kakao.x}:null},
            roadview,videos,visuals:{photos,photoReferences,photoReferenceCount:photoReferences.length,photoCount:photos.length,videoCount:videos.records.length,emptyNote:null},instructions:packet.instructions+'\n'+LANDMARK_INSTRUCTIONS+'\n'+SCOPE_INSTRUCTIONS};
          const tourPlan = buildPlaceDocentTourV2({packet:{...responsePacket,landmarkEvidenceIds:landmark.landmarkSceneIds},placeRecords:[],photos,videos,placeEvidenceLinks:{items:[]},regionalHistoryFacts:{records:[]}});
          responsePacket.instructions += '\n'+docentTourInstructions(tourPlan)+'\n현재 모습에 roadview.url이 있으면 “카카오 로드뷰 열기” 링크를, 없으면 roadview.searchUrl을 “카카오맵에서 장소 확인” 링크로 제공하세요. 로드뷰 촬영일은 확인되지 않았으며 과거 기록 사진으로 인용하지 마세요.';
          responsePacket.instructions += '\n'+PHOTO_REFERENCE_INSTRUCTIONS;
          responsePacket.instructions += languageBlock(language);
          const result = textResult({...responsePacket,tourPlan});
          const imageBlocks = await archiveImageBlocks(photos);
          return {...result,content:[...result.content,...imageBlocks],structuredContent:{photos,photoReferences,photoPreviews:photos,language,tourPlan,roadview,districtArchive,bigQueryAreaResearch,instructions:responsePacket.instructions}};
        }
        const address = await verifyAddress(token!, env);
        const [placeEvidenceLinks,regionalHistoryFacts]=await Promise.all([archivePlaceEvidenceLinks(env.DB,{buildingManagementNumber:address.bdMgtSn,pnu:parcelNumber(address)}),archiveApprovedHistoricalFacts(env.DB,address.sggNm,address.emdNm)]);
        const story = getFullDocentStory(address.sggNm, address.emdNm);
        const registerContext=await getPlaceRegisterContext(address,env);
        const placeRecords=registerContext.records;
        const packet=await generatePlaceAnswer({address,story,placeRecords,question:input.question,questionType:input.questionType});
        await logClientDocent(env.DB,{event:'retrieval',ms:Date.now()-startedAt,ok:packet.status==='ready',records:packet.neighborhood.selected,type:input.questionType});
        const videos=await getDocentVideoCandidates(address.sggNm,address.emdNm);
        const regular=guidePhotos(packet).map(photo=>presentGuidePhoto(photo,{district:address.sggNm,dong:address.emdNm,buildingName:address.bdNm}));
        const regionalPhotos=getRegionalHistoricalPhotoPreviews(address.sggNm,address.emdNm);
        const photos=localizePhotoNotes(selectDocentPhotos([...getPlaceNamePhotos(address.bdNm,address.sggNm),...regular,...regionalPhotos]),language,address.sggNm,address.emdNm);
        const research=placeResearchCandidates(address.sggNm,address.emdNm,address.bdNm);
        const pendingPoint = coordinates(address,env).catch(() => null);
        const [districtArchive,bigQueryAreaResearch,bigQueryResearch,bigQueryGitHubResearch,hansungArchive,point] = await Promise.all([
          searchDistrictArchive({...address,district:address.sggNm,dong:address.emdNm,placeName:address.bdNm}),
          pointSoon(pendingPoint).then(point => bigQueryAreaCandidates(request,{...address,pnu:parcelNumber(address)},toPoint(point))),
          bigQueryPlaceCandidates(request,address),
          bigQueryGitHubCandidates(request,{district:address.sggNm,dong:address.emdNm,placeName:address.bdNm}),
          bigQueryHansungArchive(request,{roadAddr:address.roadAddr,district:address.sggNm}),
          pendingPoint,
        ]);
        const roadview = {
          provider: '카카오맵',
          searchUrl: 'https://map.kakao.com/link/search/'+encodeURIComponent(address.roadAddr),
          url: point?.status === 'verified' && point.x != null && point.y != null
            ? `https://map.kakao.com/link/roadview/${point.y},${point.x}`
            : null,
        };
        const photoReferences=collectDocentPhotoReferences({placeName:address.bdNm,districtArchive,bigQueryAreaResearch,excludeSources:misnamedPhotoSources});
        const responsePacket={...packet,language,roadview,research,districtArchive,bigQueryResearch,bigQueryAreaResearch,bigQueryGitHubResearch,hansungArchive,placeEvidenceLinks,regionalHistoryFacts,videos,registerDiagnostics:registerContext.diagnostics,visuals:{photos,photoReferences,photoReferenceCount:photoReferences.length,photoCount:photos.length,videoCount:videos.records.length,emptyNote:null},instructions:packet.instructions+(hansungArchive?.records.length ? ' hansungArchive는 한성대 공식 아카이브 원문 목록입니다. 관련 기록은 제목과 원문 링크로 안내하고, 기록 본문에서 확인한 사실만 해설에 인용하세요.' : '')+' bigQueryResearch와 bigQueryGitHubResearch에는 검토 후보와 원문 링크만 있습니다. 확정 근거나 시각자료로 사용하지 마세요.\n'+SCOPE_INSTRUCTIONS+'\nplaceEvidenceLinks의 usableAsDirectEvidence가 true인 항목만 승인된 직접 장소 근거로 사용하세요. false인 항목은 미승인 후보이며 relation 범위를 넘겨 설명하지 마세요.\nregisterDiagnostics의 current.status가 ready일 때만 현재 건물의 공식 대장정보로 설명하세요. 사용승인일을 최초 건립일로 말하지 마세요. closed.status가 ready여도 폐쇄말소대장은 같은 필지의 과거 대장 후보입니다. 폐쇄 유형·건물 PK·현재 건물의 PK와 명칭을 대조하기 전에는 철거, 동일 건물, 이전 부지라고 단정하지 마세요. same_parcel_historical_candidate와 identity_ambiguous는 후보 상태이며 건물 직접 이력으로 인용하지 마세요. key_missing, unauthorized, query_failed, schema_mismatch는 조회 실패 상태이지 자료 없음이 아닙니다.\nphotos의 imageUrl은 같은 evidenceId의 원문 자료에 연결된 참고 이미지입니다. 동네·주변 범위 사진은 입력한 건물 자체의 사진이나 직접 역사 근거가 아닙니다. formalEvidenceApproval 상태를 바꾸지 않으며 사진 자체만으로 역사 주장을 뒷받침하지 않습니다. 이미지 블록은 AI가 사진을 확인하는 용도이며 사용자 화면에는 보이지 않습니다. 사용자에게 사진을 보여 주려면 사진을 다루는 문단 바로 뒤에서 show_place_photos를 호출하세요. 사진 카드가 표시되는 환경에서는 본문에 이미지 마크다운을 쓰지 말고, 사진 캡션에 날짜·소장기관·장소 범위와 sourceUrl 원문 링크를 함께 적으세요. 사진과 연결된 evidenceId를 확인하고 해당 건물·부지 사진과 동네 맥락 사진을 명확히 구별하세요. 사진의 표시 순서는 직접 장소 기록, 주변 기록, 동네 기록을 우선하되 시간 흐름과 설명 관련성을 고려하세요. 일반 이미지 검색 결과를 MCP 기록 사진과 섞어 쓰지 마세요. 필요하면 해설 끝 「웹 검색 참고 사진」 별도 섹션에만 두고 「MCP 기록이 아닌 웹 검색 사진」임을 밝히세요. 출처는 각 사진 캡션과 해당 역사 문단에 가깝게 연결하세요. 사진을 직접 볼 수 없는 독자도 이해하도록, 기록 본문에서 확인되는 구체적인 단서와 그 의미를 해설하세요. relatedEvidenceIds는 다른 시기나 생활 모습과 연결할 후보입니다. 실제 같은 장소·시점인지 확인하고, 맞는 자료가 없으면 일반 현장 해설을 이어가세요. 관련 영상은 이야기와 연결될 때 원문으로 안내하고 시간 링크는 verifiedSegments만 사용하세요. research는 GitHub 조사자료 후보로 확정 근거 ID가 아닙니다. 검토·권리·장소 상태를 내부적으로 확인하고 검증된 항목만 필요한 문단에 사용하세요.'};
        const tourPlan=buildPlaceDocentTourV2({packet:responsePacket,placeRecords,photos,videos,placeEvidenceLinks,regionalHistoryFacts});
        responsePacket.instructions+='\n'+docentTourInstructions(tourPlan)+'\n현재 모습에 roadview.url이 있으면 “카카오 로드뷰 열기” 링크를 제공하세요. 없으면 roadview.searchUrl을 “카카오맵에서 주소 확인” 링크로 제공하세요. 로드뷰 촬영일·촬영 가능 여부는 확인되지 않았으며 로드뷰를 과거 기록 사진으로 인용하지 마세요.';
        responsePacket.instructions+='\n'+PHOTO_REFERENCE_INSTRUCTIONS;
        responsePacket.instructions+=languageBlock(language);
        const result=textResult({...responsePacket,tourPlan});
        const imageBlocks=await archiveImageBlocks(photos);
        return {...result,content:[...result.content,...imageBlocks],structuredContent:{photos,photoReferences,photoPreviews:photos,language,tourPlan,roadview,registerDiagnostics:registerContext.diagnostics,districtArchive,bigQueryAreaResearch,instructions:responsePacket.instructions}};
      }
      case SHOW_PLACE_PHOTOS:
        return showPlacePhotos(args);
      case 'get_answer_stats': {
        const input = z.object({days: z.number().int().min(1).max(365).default(30)}).strict().parse(args);
        return textResult(await placeAnswerStats(env.DB, input.days));
      }
      case 'get_archive_stats': {
        z.object({}).strict().parse(args);
        if (!env.DB) return textResult({available:false,status:'unavailable',errorCode:'ARCHIVE_NOT_CONFIGURED',note:'D1 연결 설정이 없어 역사자료 통계를 조회하지 못했습니다. MCP 도구 인자는 정상 처리되었습니다. 서버 운영 설정에서 D1 DB 바인딩과 식별정보를 확인해야 합니다.'});
        let stats: Record<string, unknown>;
        try { stats = await archiveStats(env.DB); }
        catch { return textResult({available:false,status:'query_failed',errorCode:'ARCHIVE_QUERY_FAILED',note:'D1 연결은 설정되어 있지만 자료 통계 조회가 실패했습니다. 서버 로그에서 해당 요청 ID의 D1 오류를 확인해야 합니다. 입력 인자 오류로 판정하지 않았습니다.'}); }
        // Return public counts only. Import logs can contain internal operational notes.
        const {sources, districts, dongs, historicalAreas, passages, facts, assets, originalSources, rightsChecked, storage, coverageNote} = stats;
        return textResult({available:true,sources, districts, dongs, historicalAreas, passages, facts, assets, originalSources, rightsChecked, storage, coverageNote});
      }
      default:
        throw new Error('Unknown tool');
    }
  } catch (error) {
    if(name==='prepare_place_answer'||name==='generate_place_answer')await logClientDocent(env.DB,{event:'retrieval',ms:Date.now()-startedAt,ok:false,records:0});
    if (error instanceof z.ZodError) {
      return {content: [{type: 'text', text: '도구 입력 형식을 확인해 주세요.'}], isError: true,errorType:'invalid_input'};
    }
    if (error instanceof ServiceError) {
      return {content: [{type: 'text', text: error.message}], isError: true,errorType:'service_error'};
    }
    throw error;
  }
}

/** Bound streamed bodies as well as requests with Content-Length. */
export async function POST(request: Request) {
  const rejected=originError(request,configuredMcpOrigins(env.MCP_ALLOWED_ORIGINS))??acceptError(request);
  if(rejected){earlyLog(request,'transport',rejected.status);return rejected;}
  if(!allowMcpRequest())return Response.json(rpcError(null,-31000,'Too many requests'),{status:429,headers:{...headers,'Retry-After':'60'}});
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
    return Response.json(rpcError(null, -32600, 'Content-Type must be application/json'), {status: 415, headers});
  }
  const declaredLength = Number(request.headers.get('content-length'));
  if (declaredLength > MAX_BODY_BYTES) {
    return Response.json(rpcError(null, -32600, 'Request too large'), {status: 413, headers});
  }
  const reader = request.body?.getReader();
  let body = '';
  let size = 0;
  if (reader) {
    const decoder = new TextDecoder();
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY_BYTES) {
          await reader.cancel();
          return Response.json(rpcError(null, -32600, 'Request too large'), {status: 413, headers});
        }
        body += decoder.decode(value, {stream: true});
      }
      body += decoder.decode();
    } catch {
      return Response.json(rpcError(null, -32700, 'Unable to read request'), {status: 400, headers});
    } finally {
      reader.releaseLock();
    }
  }
  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    return Response.json(rpcError(null, -32700, 'Parse error'), {status: 400, headers});
  }
  const invalidProtocol=protocolError(request,message);
  if(invalidProtocol){earlyLog(request,'protocol',invalidProtocol.status,message);return invalidProtocol;}
  const gallery=galleryMode(request,(env as unknown as Record<string,string|undefined>).MCP_GALLERY);
  const response = await handleMcpMessage(message, tools, (name, args) => auditedCall(env.DB,name,clientHint(request),()=>execute(request, name, args)), {gallery,variant:galleryVariant(request)});
  debugLog(request,message,response,gallery);
  if (response === undefined) return new Response(null, {status: 202, headers});
  // JSON-RPC errors travel in a 200 body. Streamable HTTP clients read HTTP 404 as
  // "session/endpoint gone", which made registration fail on an unknown probe method.
  return Response.json(response, {headers,status:200});
}

function earlyLog(request:Request,stage:string,status:number,message?:unknown){
  if(process.env.VERCEL_ENV!=='preview'&&process.env.MCP_DEBUG_LOG!=='1')return;
  const m=(message&&typeof message==='object'?message:{}) as Record<string,unknown>;
  console.log('[mcp-debug]',JSON.stringify({rejectedAt:stage,status,method:m.method??null,query:new URL(request.url).search,ua:request.headers.get('user-agent'),origin:request.headers.get('origin'),accept:request.headers.get('accept'),contentType:request.headers.get('content-type'),protocol:request.headers.get('mcp-protocol-version'),mcpMethod:request.headers.get('mcp-method'),mcpName:request.headers.get('mcp-name')}));
}

/** Preview-only trace of what a registering client sent and what it got back (no bodies, no tokens). */
function debugLog(request:Request,message:unknown,response:unknown,gallery:string){
  if(process.env.VERCEL_ENV!=='preview'&&process.env.MCP_DEBUG_LOG!=='1')return;
  const m=(message&&typeof message==='object'?message:{}) as Record<string,unknown>;
  const p=(m.params&&typeof m.params==='object'?m.params:{}) as Record<string,unknown>;
  const r=(response&&typeof response==='object'?response:{}) as Record<string,unknown>;
  const pick=(h:string)=>request.headers.get(h);
  console.log('[mcp-debug]',JSON.stringify({method:m.method,id:m.id??null,uri:p.uri??null,tool:p.name??null,paramKeys:Object.keys(p),
    query:new URL(request.url).search,gallery,ua:pick('user-agent'),protocol:pick('mcp-protocol-version'),mcpMethod:pick('mcp-method'),mcpName:pick('mcp-name'),session:pick('mcp-session-id'),accept:pick('accept'),
    status:response===undefined?202:200,error:(r.error as Record<string,unknown>|undefined)??null,resultKeys:r.result&&typeof r.result==='object'?Object.keys(r.result as object):null,bytes:response===undefined?0:JSON.stringify(response).length}));
}

export function GET(request:Request){console.log('[mcp-debug]',JSON.stringify({httpMethod:request.method,query:new URL(request.url).search,ua:request.headers.get('user-agent'),accept:request.headers.get('accept')}));return unsupportedMcpMethod(request,configuredMcpOrigins(env.MCP_ALLOWED_ORIGINS));}
export const DELETE=GET;
export const HEAD=GET;
export function OPTIONS(request:Request){return originError(request,configuredMcpOrigins(env.MCP_ALLOWED_ORIGINS))??new Response(null,{status:204,headers:{...headers,Allow:'POST, OPTIONS'}});}
