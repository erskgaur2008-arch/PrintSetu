using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using PrintSetu.Contracts;
using PrintSetu.Core;

namespace PrintSetu.LocalService.Cloud;

/// <summary>
/// Fetches minimal non-PII subscription activation status from the PrintSetu Cloud API.
/// </summary>
public sealed class CloudLicenseStatusClient
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };

    private readonly HttpClient _httpClient;

    public CloudLicenseStatusClient(HttpClient httpClient)
    {
        _httpClient = httpClient;
    }

    public async Task<(bool Ok, CloudLicenseStatusPayload? Payload, ApiError? Error)> FetchStatusAsync(
        string? cloudBaseUrl,
        string shopIdOrSlug,
        CancellationToken cancellationToken)
    {
        Uri statusUri;
        try
        {
            statusUri = ShopLicenseStore.BuildCloudStatusUri(cloudBaseUrl, shopIdOrSlug);
        }
        catch (ArgumentException ex)
        {
            return (false, null, new ApiError("invalid_request", ex.Message));
        }

        try
        {
            using HttpResponseMessage response = await _httpClient.GetAsync(statusUri, cancellationToken).ConfigureAwait(false);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                return (false, null, new ApiError("shop_not_found", $"Shop '{shopIdOrSlug}' was not found in Super Admin."));
            }

            if (!response.IsSuccessStatusCode)
            {
                return (false, null, new ApiError("cloud_error", $"Cloud server returned HTTP {(int)response.StatusCode}."));
            }

            CloudLicenseStatusPayload? payload = await response.Content
                .ReadFromJsonAsync<CloudLicenseStatusPayload>(JsonOptions, cancellationToken)
                .ConfigureAwait(false);

            if (payload is null || string.IsNullOrWhiteSpace(payload.ShopId))
            {
                return (false, null, new ApiError("invalid_cloud_response", "Cloud server returned an unreadable status response."));
            }

            return (true, payload, null);
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return (false, null, new ApiError("cloud_timeout", "Cloud activation check timed out. Try again or use an offline PSETU1 key."));
        }
        catch (HttpRequestException ex)
        {
            return (false, null, new ApiError("cloud_unreachable", $"Could not reach cloud server ({ex.Message})."));
        }
    }
}
