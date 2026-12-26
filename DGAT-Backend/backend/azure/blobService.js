// backend/azure/blobService.js
const {
  BlobServiceClient,
  generateBlobSASQueryParameters,
  BlobSASPermissions,
  SASProtocol,
  StorageSharedKeyCredential
} = require('@azure/storage-blob');

const SAMPLE_CONTAINER =
  process.env.AZURE_SAMPLE_CONTAINER_NAME || 'sample-data';
const SAMPLE_MANIFEST_BLOB =
  process.env.AZURE_SAMPLE_MANIFEST_BLOB || 'samples.json';

function getServiceClient() {
  const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING;
  return BlobServiceClient.fromConnectionString(connectionString);
}

async function generateUploadSasToken(containerName, blobName) {
  try {
    const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING;
    const blobServiceClient = BlobServiceClient.fromConnectionString(connectionString);
    const containerClient = blobServiceClient.getContainerClient(containerName);

    await containerClient.createIfNotExists();

    // Slightly in the past to avoid clock-skew issues
    const startsOn = new Date(Date.now() - 5 * 60 * 1000);
    const expiresOn = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

    const accountNameMatch = connectionString.match(/AccountName=([^;]+)/i);
    const accountKeyMatch = connectionString.match(/AccountKey=([^;]+)/i);

    if (!accountNameMatch || !accountKeyMatch) {
      throw new Error('Invalid AZURE_STORAGE_CONNECTION_STRING format in .env');
    }

    const accountName = accountNameMatch[1];
    const accountKey = accountKeyMatch[1];

    const sharedKeyCredential = new StorageSharedKeyCredential(accountName, accountKey);

    const sasOptions = {
      containerName,
      blobName,
      permissions: BlobSASPermissions.parse('racw'),
      startsOn,
      expiresOn,
      protocol: SASProtocol.HttpsAndHttp
    };

    const sasToken = generateBlobSASQueryParameters(
      sasOptions,
      sharedKeyCredential
    ).toString();

    const blobUrl = `${containerClient.getBlockBlobClient(blobName).url}?${sasToken}`;

    console.log(`✅ Generated SAS token for: ${blobName}`);
    return { blobUrl, blobName };
  } catch (error) {
    console.error('❌ Error inside generateUploadSasToken:', error.message);
    throw error;
  }
}

async function listSamples() {
  const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING;
  const serviceClient = BlobServiceClient.fromConnectionString(connectionString);
  const containerClient = serviceClient.getContainerClient(SAMPLE_CONTAINER);

  if (!(await containerClient.exists())) return [];

  let entries = [];
  const manifestBlob = containerClient.getBlobClient(SAMPLE_MANIFEST_BLOB);

  if (await manifestBlob.exists()) {
    const buffer = await manifestBlob.downloadToBuffer();
    entries = JSON.parse(buffer.toString('utf8'));
  } else {
    for await (const blob of containerClient.listBlobsFlat()) {
      if (blob.name.toLowerCase().endsWith('.h5ad')) {
        entries.push({
          id: blob.name
            .replace(/\.h5ad$/i, '')
            .replace(/[^a-zA-Z0-9._-]/g, '-'),
          blobName: blob.name,
          displayName: blob.name,
          description: 'Example spatial transcriptomics dataset'
        });
      }
    }
  }

  const results = [];
  for (const entry of entries) {
    if (!entry.blobName) continue;
    const blobClient = containerClient.getBlobClient(entry.blobName);
    if (!(await blobClient.exists())) continue;

    const props = await blobClient.getProperties();
    results.push({
      id: entry.id || entry.blobName,
      blobName: entry.blobName,
      displayName: entry.displayName || entry.blobName,
      description: entry.description || '',
      sizeMB: entry.sizeMB || +(props.contentLength / (1024 * 1024)).toFixed(2)
    });
  }

  return results;
}

async function getSample(sampleId) {
  const samples = await listSamples();
  const sample = samples.find((s) => s.id === sampleId);
  if (!sample) throw new Error('Sample not found');
  return sample;
}

async function generateSampleDownloadUrl(sampleId) {
  const sample = await getSample(sampleId);
  const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING;
  const serviceClient = BlobServiceClient.fromConnectionString(connectionString);
  const containerClient = serviceClient.getContainerClient(SAMPLE_CONTAINER);
  const blobClient = containerClient.getBlobClient(sample.blobName);

  const accountName = connectionString.match(/AccountName=([^;]+)/i)[1];
  const accountKey = connectionString.match(/AccountKey=([^;]+)/i)[1];
  const credential = new StorageSharedKeyCredential(accountName, accountKey);

  const startsOn = new Date(Date.now() - 5 * 60 * 1000);
  const expiresOn = new Date(Date.now() + 15 * 60 * 1000);

  const sas = generateBlobSASQueryParameters(
    {
      containerName: SAMPLE_CONTAINER,
      blobName: sample.blobName,
      permissions: BlobSASPermissions.parse('r'),
      startsOn,
      expiresOn,
      protocol: SASProtocol.HttpsAndHttp
    },
    credential
  ).toString();

  return `${blobClient.url}?${sas}`;
}

module.exports = {
  generateUploadSasToken,
  listSamples,
  getSample,
  generateSampleDownloadUrl,
  SAMPLE_CONTAINER
};