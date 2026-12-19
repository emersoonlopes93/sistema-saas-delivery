import test from 'node:test';
import assert from 'node:assert/strict';
import { GeoapifyGeocodingProvider } from './modules/orders/geocoding.provider.js';
import { deliveryQuoteInputSchema } from '@saas/contracts';

const scope = {tenantId:'tenant-a',storeId:'store-a',cityHint:'Mongaguá',stateHint:'SP'};
const address = {zipCode:'11735-614', street:'Rua Antônio Humberto Tórtura',number:'779',neighborhood:'Agenor de Campos',city:'Mongaguá',state:'SP'};
const point = {longitude:-46.69,latitude:-24.12};
const result = {lat:point.latitude,lon:point.longitude,street:'Rua Antônio Humberto Tortora',suburb:address.neighborhood,city:address.city,state_code:'SP',postcode:'11730-000',country_code:'br',result_type:'street',rank:{confidence:.9}};
const json = (data:unknown) => new Response(JSON.stringify(data),{status:200});

test('postal search returns current CEP even when geographic autocomplete is empty', async()=>{
  const provider = new GeoapifyGeocodingProvider({apiKey:'fake',fetchImpl:async input=>{
    const url=new URL(String(input));
    if(url.hostname==='viacep.com.br'){
      assert.match(decodeURIComponent(url.pathname),/rua antonio humberto tortura\/json\/$/);
      return json([{cep:address.zipCode,logradouro:address.street,bairro:address.neighborhood,localidade:address.city,uf:address.state}]);
    }
    return json({results:[]});
  }});
  const actual=await provider.autocompleteAddress({text:'Rua Antônio Humberto Tórtura, 779, Mongaguá/SP'},scope);
  assert.equal(actual.status,'ok');
  if(actual.status==='ok'){
    assert.equal(actual.suggestions[0]?.zipCode,'11735614');
    assert.equal(actual.suggestions[0]?.street,address.street);
    assert.equal(actual.suggestions[0]?.number,null);
    assert.equal(actual.suggestions[0]?.isConfirmableBuildingLevel,false);
  }
});

test('a confirmed point requires a nearby matching street, city, state and neighborhood',async()=>{
  for(const [candidate,expected] of [[result,'resolved'],[{...result,street:'Rua Outra'},'insufficient_precision'],[{...result,suburb:'Outro bairro'},'insufficient_precision'],[{...result,lon:-46.80},'insufficient_precision']] as const){
    const provider=new GeoapifyGeocodingProvider({apiKey:'fake',fetchImpl:async input=>{
      assert.equal(new URL(String(input)).pathname,'/v1/geocode/reverse');
      return json({results:[candidate]});
    }});
    const actual=await provider.validateConfirmedLocation(address,point,scope);
    assert.equal(actual.status,expected);
    if(actual.status==='resolved'){
      assert.equal(actual.precision,'user_confirmed');
      assert.equal(actual.provider,'geoapify_user_confirmed');
      assert.deepEqual(actual.coordinates,point);
      assert.equal(actual.normalizedAddress?.zipCode,address.zipCode);
    }
  }
});

test('quote contract rejects coordinates outside permitted bounds and accepts explicit point',()=>{
  assert.equal(deliveryQuoteInputSchema.safeParse({address,confirmedLocation:point}).success,true);
  assert.equal(deliveryQuoteInputSchema.safeParse({address,confirmedLocation:{longitude:181,latitude:0}}).success,false);
});
